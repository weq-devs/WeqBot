import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { guildText, readGuildItems } from './records';

export interface GuildMember {
  tinyId: string;
  name: string;
  avatarUrl: string;
  role: number | null;
  type: number | null;
}

const MEMBER_LIST = 'cmd0xf5b.GetAggregationalMemberList/HandleProcess';
const MEMBER_SEARCH = 'member_search_interface.Handler/HandleProcess6';
const MEMBER_FILTER = {
  uint32_need_member_name: 1,
  uint32_need_join_time: 1,
  uint32_need_role: 1,
  uint32_need_type: 1,
  uint32_need_be_admin_time: 1,
  uint32_need_client_identity: 1,
  uint32_need_presence: 1,
  uint32_avatar_meta: 1,
  uint32_need_gender: 1,
  need_shutup_expire_time: 1,
  uint32_online_state: 1,
  uint32_need_show_tags: 1,
  channel_role_type: 1,
};

/**
 * `bytes_avatar_meta` 形如 `0#<userKey>#<sizeFlag>#<timestamp>`；type=0 走 qlogo，
 * type=1 走频道 profile CDN。规则与消息、语音成员的头像一致。
 */
function avatarUrl(meta: string, size = 100): string {
  const parts = meta.split('#');
  if (parts.length < 4) return '';
  const type = Number.parseInt(parts[0]!, 10);
  const key = parts[1]!;
  const flag = Number.parseInt(parts[2]!, 10);
  const timestamp = parts[3]!;
  // type=1 的 key 是频道 CDN 路径（可能带 `/`），type=0 是 qlogo 的 k 参数。
  if (!key || /[^A-Za-z0-9_&=./-]/.test(key)) return '';
  if (type === 1) {
    return `https://qqchannel-profile-1251316161.file.myqcloud.com/${encodeURIComponent(key)}/${flag & 4 ? size : 100}?=${timestamp}`;
  }
  if (type !== 0) return '';
  return `https://thirdqq.qlogo.cn/g?b=oidb&k=${key}&s=${size}&t=${timestamp}`;
}

function memberOf(row: Record<string, unknown>): GuildMember | null {
  const tinyId = row.uint64_tinyid;
  if (typeof tinyId !== 'string' || !/^\d+$/.test(tinyId)) return null;
  return {
    tinyId,
    name: guildText(row.bytes_member_name),
    avatarUrl: avatarUrl(guildText(row.bytes_avatar_meta)),
    role: typeof row.uint32_role === 'number' ? row.uint32_role : null,
    type: typeof row.uint32_type === 'number' ? row.uint32_type : null,
  };
}

/**
 * 频道成员列表的首批（最多 100 人，含频道主、管理员和普通成员）。网页的 @ 面板
 * 先用这一批做本地过滤，输入更具体的关键词时再走 {@link searchGuildMembers}。
 */
export async function listGuildMembers(
  credential: GuildWebCredential,
  guildId: string,
  channelId?: string,
  signal?: AbortSignal,
): Promise<GuildMember[]> {
  if (!/^\d+$/.test(guildId)) throw new TypeError('QQ 频道成员列表需要内部频道 ID');
  const data = await requestGuildRpc(credential, MEMBER_LIST, {
    bareUin: true,
    referer: guildPageTarget(guildId).referer,
    oidb: { uint32_service_type: 1 },
    body: {
      uint64_guild_id: guildId,
      uint64_channel_id: channelId ?? '0',
      uint32_get_type: 3,
      msg_member_info_filter: MEMBER_FILTER,
      uint64_start_index: '0',
      bytes_trans_buf: '',
      role_id_index: '0',
      uint64_start_uin: '0',
      uint32_get_num: 100,
      category_id: '0',
      terminal_hiddenrole_list: ['7'],
    },
    signal,
  });
  const rows = [
    ...readGuildItems(data.rpt_msg_owner_list, 'rpt_msg_owner_list'),
    ...readGuildItems(data.rpt_msg_admin_list, 'rpt_msg_admin_list'),
    ...readGuildItems(data.rpt_channel_member_list, 'rpt_channel_member_list'),
    ...readGuildItems(data.rpt_msg_normal_member_list, 'rpt_msg_normal_member_list'),
  ];
  const seen = new Set<string>();
  const members: GuildMember[] = [];
  for (const row of rows) {
    const member = memberOf(row);
    if (!member || seen.has(member.tinyId)) continue;
    seen.add(member.tinyId);
    members.push(member);
  }
  return members;
}

/** 按关键词搜索频道成员；结果不含头像，界面用默认头像兜底。 */
export async function searchGuildMembers(
  credential: GuildWebCredential,
  guildId: string,
  keyword: string,
  signal?: AbortSignal,
): Promise<GuildMember[]> {
  if (!/^\d+$/.test(guildId)) throw new TypeError('QQ 频道成员搜索需要内部频道 ID');
  const term = keyword.trim();
  if (!term) return [];
  const data = await requestGuildRpc(credential, MEMBER_SEARCH, {
    bareUin: true,
    referer: guildPageTarget(guildId).referer,
    oidb: { uint32_service_type: 5 },
    body: {
      guild_id: guildId,
      keyword: term,
      source_id: 1,
      pos: 0,
      num: 20,
      fill_option: { avatar: true },
    },
    signal,
  });
  const rows = readGuildItems(data.rpt_member_list, 'rpt_member_list');
  const members: GuildMember[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const tinyId = row.tinyid;
    if (typeof tinyId !== 'string' || !/^\d+$/.test(tinyId) || seen.has(tinyId)) continue;
    seen.add(tinyId);
    const name = typeof row.nickname === 'string' ? row.nickname : '';
    if (!name) continue;
    members.push({
      tinyId,
      name,
      avatarUrl: '',
      role: typeof row.role === 'number' ? row.role : null,
      type: typeof row.user_type === 'number' ? row.user_type : null,
    });
  }
  return members;
}
