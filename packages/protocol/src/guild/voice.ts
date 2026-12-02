/**
 * QQ 频道语音子频道的只读成员列表。
 *
 * 网页在 `/g/<频道>/voice/<子频道>` 下用 `av_userlist_read_proxy.ReadGroupTypeList`
 * 读取房间成员，每个成员带上 `channel_trans_data`（base64 protobuf），里面按
 * service_type 分包：1 是音视频设备状态（麦克风/摄像头/屏幕共享），4 是机器人
 * 播放状态。这里只解析展示需要的字段，不建立实时音视频连接。
 */

import { decode, message, type ProtoMessage } from '../protobuf';
import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { isRecord, readGuildItems } from './records';

const METHOD = 'av_userlist_read_proxy.UserListReadProxy/ReadGroupTypeList';

/** 麦克风 / 摄像头 / 屏幕共享状态：1 关闭、2 打开、3 静音。 */
const enumLike = { close: 1, open: 2, mute: 3 } as const;

const deviceState: ProtoMessage = message([
  { name: 'micState', tag: 1, type: 'int32' },
  { name: 'cameraState', tag: 2, type: 'int32' },
  { name: 'screenState', tag: 3, type: 'int32' },
  { name: 'networkQuality', tag: 4, type: 'uint32' },
  { name: 'sysMicBusy', tag: 5, type: 'uint32' },
]);

const userAvInfo: ProtoMessage = message([
  { name: 'avState', tag: 1, type: 'int32' },
  { name: 'deviceState', tag: 2, type: deviceState },
  { name: 'handUp', tag: 3, type: 'bool' },
  { name: 'inQueue', tag: 4, type: 'bool' },
]);

const serviceInfo: ProtoMessage = message([
  { name: 'serviceType', tag: 1, type: 'int32' },
  { name: 'pbInfo', tag: 2, type: 'bytes' },
]);

const transData: ProtoMessage = message([
  { name: 'sortKey', tag: 1, type: 'uint64' },
  { name: 'services', tag: 2, type: serviceInfo, repeated: true },
]);

export interface GuildVoiceMember {
  tinyId: string;
  name: string;
  avatarUrl: string;
  /** true 表示在麦（麦克风打开），false 表示关麦/静音。 */
  onMic: boolean;
  micState: number;
  cameraOn: boolean;
  screenSharing: boolean;
  /** 房间管理身份（角色 id 列表），用于界面标注。 */
  roleIds: string[];
}

export interface GuildVoiceRoom {
  /** 当前在麦人数。 */
  memberCount: number;
  /** 房间人数上限阈值、排队人数等展示信息。 */
  userNum: {
    players: number;
    viewers: number;
    openMic: number;
    queue: number;
    /** 展示阈值：超过时网页会折叠成员。 */
    showThreshold: number;
  };
  members: GuildVoiceMember[];
}

const utf8 = new TextDecoder();

function decodeTransData(value: unknown): {
  userAv: Record<string, unknown> | null;
} {
  if (typeof value !== 'string' || value === '') return { userAv: null };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(value, 'base64'));
  } catch {
    return { userAv: null };
  }
  let decoded: Record<string, unknown>;
  try {
    decoded = decode(transData, bytes);
  } catch {
    return { userAv: null };
  }
  // 只有 service_type=1 是音视频设备状态，其它分包（游戏、机器人播放）暂时不用。
  for (const service of Array.isArray(decoded.services) ? decoded.services : []) {
    if (!isRecord(service) || service.serviceType !== 1) continue;
    const info = service.pbInfo;
    if (!(info instanceof Uint8Array)) continue;
    try {
      return { userAv: decode(userAvInfo, info) };
    } catch {
      return { userAv: null };
    }
  }
  return { userAv: null };
}

function avatarUrl(meta: string, size = 100): string {
  const parts = meta.split('#');
  if (parts.length < 4) return '';
  const type = Number.parseInt(parts[0]!, 10);
  const key = parts[1]!;
  const flag = Number.parseInt(parts[2]!, 10);
  const timestamp = parts[3]!;
  if (!key || /[^A-Za-z0-9_&=.-]/.test(key)) return '';
  if (type === 1) {
    return `https://qqchannel-profile-1251316161.file.myqcloud.com/${encodeURIComponent(key)}/${flag & 4 ? size : 100}?=${timestamp}`;
  }
  if (type !== 0) return '';
  return `https://thirdqq.qlogo.cn/g?b=oidb&k=${key}&s=${size}&t=${timestamp}`;
}

/**
 * 这些 `bytes_*` 字段在 JSON 响应里是 base64 字符串；少量接口会直接给原始
 * 字节，两种都要兼容。同一批响应里纯 base64 的解码结果是可打印文本，因此
 * 先按 base64 解，结果不合法时再退回原文。
 */
function decodedString(value: unknown): string {
  if (value instanceof Uint8Array) return utf8.decode(value);
  if (typeof value !== 'string' || value === '') return '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return value;
  const decoded = Buffer.from(value, 'base64').toString('utf8');
  return decoded.includes('�') ? value : decoded;
}

function num(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : typeof value === 'number' ? value : 0;
}

/** 读取语音子频道当前在线成员与设备状态。 */
export async function getGuildVoiceRoom(
  credential: GuildWebCredential,
  target: { guild: string; channelId: string },
  signal?: AbortSignal,
): Promise<GuildVoiceRoom> {
  if (!/^\d+$/.test(target.channelId)) throw new TypeError('QQ 频道子频道 ID 必须是数字字符串');
  const { guildId, referer } = guildPageTarget(target.guild);
  if (!guildId) throw new TypeError('QQ 频道语音房间需要内部频道 ID，不能用频道短号');
  const data = await requestGuildRpc(credential, METHOD, {
    referer: `${referer}/voice/${target.channelId}`,
    oidb: { uint32_command: '0x11ed', uint32_service_type: '1' },
    body: {
      uint64_guild_id: guildId,
      uint64_channel_id: target.channelId,
      auth_meta: '',
      claims: [{ group_type: 1 }, { group_type: 2 }],
      app_id: 0,
      not_use_cache: 1,
    },
    signal,
  });
  const userNum = isRecord(data.user_num) ? data.user_num : {};
  const list = readGuildItems(
    isRecord(data.group_type_list) ? data.group_type_list.group_type_members : undefined,
    'group_type_members',
  );
  const members: GuildVoiceMember[] = [];
  for (const block of list) {
    if (num(block.group_type) !== 1) continue;
    for (const raw of readGuildItems(block.rpt_member_list, 'rpt_member_list')) {
      const { userAv } = decodeTransData(raw.channel_trans_data);
      const devices = isRecord(userAv?.deviceState) ? userAv.deviceState : {};
      const micState = num(devices.micState);
      members.push({
        tinyId: typeof raw.uint64_tinyid === 'string' ? raw.uint64_tinyid : '',
        name:
          decodedString(raw.bytes_member_name) || decodedString(raw.bytes_nick_name) || '频道成员',
        avatarUrl: avatarUrl(decodedString(raw.bytes_avatar_meta)),
        onMic: micState === enumLike.open,
        micState,
        cameraOn: num(devices.cameraState) === enumLike.open,
        screenSharing: num(devices.screenState) === enumLike.open,
        roleIds: Array.isArray(raw.my_roles)
          ? raw.my_roles.flatMap((role) =>
              isRecord(role) && typeof role.role_id === 'string' ? [role.role_id] : [],
            )
          : [],
      });
    }
  }
  // 在麦成员优先，其余保持服务端顺序。
  members.sort((a, b) => Number(b.onMic) - Number(a.onMic));
  return {
    memberCount: members.length,
    userNum: {
      players: num(userNum.channel_players_num),
      viewers: num(userNum.channel_viewers_num),
      openMic: num(userNum.channel_openmic_num),
      queue: num(userNum.channel_queue_num),
      showThreshold: num(userNum.channel_user_show_threshold),
    },
    members,
  };
}
