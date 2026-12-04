import { WebRequestError } from '../web/http';
import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { guildText, readGuildItems } from './records';

export interface GuildMember {
  tinyId: string;
  name: string;
  avatarUrl: string;
  role: number | null;
  type: number | null;
}

export interface GuildMemberCursor {
  index: string;
  transBuf: string;
}

interface GuildMemberIdentity {
  kind:
    | 'owner'
    | 'admin'
    | 'robot'
    | 'channelAdmin'
    | 'visitor'
    | 'categoryAdmin'
    | 'custom'
    | 'member';
  name: string;
}

export interface GuildMemberPage {
  items: (GuildMember & { identity: GuildMemberIdentity })[];
  next: GuildMemberCursor | null;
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
  uint32_online_state: 1,
  uint32_need_show_tags: 1,
};

const regularMember = { kind: 'member', name: '普通成员' } as const;
const owner = { kind: 'owner', name: '频道主' } as const;
const admin = { kind: 'admin', name: '管理员' } as const;
const robot = { kind: 'robot', name: '机器人' } as const;
const identities = new Map<string, GuildMemberIdentity>([
  ['1', regularMember],
  ['2', admin],
  ['3', robot],
  ['4', owner],
  ['5', { kind: 'channelAdmin', name: '子频道管理员' }],
  ['6', { kind: 'visitor', name: '访客' }],
  ['7', { kind: 'categoryAdmin', name: '分组管理员' }],
]);
const identityOrder = {
  owner: 0,
  admin: 1,
  robot: 2,
  channelAdmin: 3,
  categoryAdmin: 4,
  custom: 5,
  visitor: 6,
  member: 7,
} as const satisfies Record<GuildMemberIdentity['kind'], number>;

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

function requestMemberList(
  credential: GuildWebCredential,
  guildId: string,
  channelId: string | undefined,
  fields: {
    filter: Record<string, number>;
    index: string;
    transBuf: string | null;
    roleIndex?: string;
    signal?: AbortSignal | undefined;
  },
) {
  if (!/^\d+$/.test(guildId)) throw new TypeError('QQ 频道成员列表需要内部频道 ID');
  return requestGuildRpc(credential, MEMBER_LIST, {
    bareUin: true,
    referer: guildPageTarget(guildId).referer,
    oidb: { uint32_service_type: 1 },
    body: {
      uint64_guild_id: guildId,
      uint64_channel_id: channelId ?? '0',
      uint32_get_type: 3,
      msg_member_info_filter: fields.filter,
      uint64_start_index: fields.index,
      bytes_trans_buf: fields.transBuf,
      ...(fields.roleIndex === undefined ? {} : { role_id_index: fields.roleIndex }),
      uint64_start_uin: '0',
      uint32_get_num: 100,
      category_id: '0',
      terminal_hiddenrole_list: ['7'],
    },
    signal: fields.signal,
  });
}

/** 供 @ 面板读取首批候选，输入具体的关键词时走 {@link searchGuildMembers}。 */
export async function listGuildMembers(
  credential: GuildWebCredential,
  guildId: string,
  channelId?: string,
  signal?: AbortSignal,
): Promise<GuildMember[]> {
  const data = await requestMemberList(credential, guildId, channelId, {
    filter: { ...MEMBER_FILTER, need_shutup_expire_time: 1, channel_role_type: 1 },
    index: '0',
    transBuf: '',
    roleIndex: '0',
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

/** 读取频道成员和身份组。下一页原样传回服务端给出的索引和不透明令牌。 */
export async function getGuildMemberPage(
  credential: GuildWebCredential,
  target: { guildId: string; channelId?: string | undefined },
  cursor?: GuildMemberCursor,
  signal?: AbortSignal,
): Promise<GuildMemberPage> {
  const data = await requestMemberList(credential, target.guildId, target.channelId, {
    filter: MEMBER_FILTER,
    index: cursor?.index ?? '0',
    transBuf: cursor?.transBuf ?? null,
    ...(cursor ? {} : { roleIndex: '2' }),
    signal,
  });

  const members = new Map<string, GuildMemberPage['items'][number]>();
  function add(rows: Record<string, unknown>[], groupIdentity?: GuildMemberIdentity) {
    for (const row of rows) {
      const member = memberOf(row);
      if (!member) continue;
      const identity = groupIdentity ?? identities.get(String(member.role)) ?? regularMember;
      const previous = members.get(member.tinyId);
      if (!previous || identityOrder[identity.kind] < identityOrder[previous.identity.kind]) {
        members.set(member.tinyId, { ...member, identity });
      }
    }
  }
  for (const group of readGuildItems(data.role_member_list, 'role_member_list')) {
    const identity = identities.get(String(group.role_id)) ?? {
      kind: 'custom',
      name: guildText(group.name).trim() || '自定义身份',
    };
    add(readGuildItems(group.rpt_member_list, 'role_member_list.rpt_member_list'), identity);
  }
  add(readGuildItems(data.rpt_msg_owner_list, 'rpt_msg_owner_list'), owner);
  add(readGuildItems(data.rpt_msg_admin_list, 'rpt_msg_admin_list'), admin);
  add(readGuildItems(data.rpt_msg_robot_list, 'rpt_msg_robot_list'), robot);
  add(readGuildItems(data.rpt_channel_member_list, 'rpt_channel_member_list'));
  add(readGuildItems(data.rpt_msg_normal_member_list, 'rpt_msg_normal_member_list'));
  const items = [...members.values()].sort(
    (left, right) => identityOrder[left.identity.kind] - identityOrder[right.identity.kind],
  );

  const finished = data.uint32_all_is_finished;
  if (typeof finished === 'number' && finished > 0) return { items, next: null };
  const index = data.uint64_next_index ?? '0';
  const transBuf = data.bytes_trans_buf ?? '';
  if (
    typeof index !== 'string' ||
    !/^\d{1,24}$/.test(index) ||
    typeof transBuf !== 'string' ||
    transBuf.length > 32768
  ) {
    throw new WebRequestError('decode', 'QQ 频道成员分页游标格式无效');
  }
  if (index === '0' && !transBuf && finished !== 0) return { items, next: null };
  if (index === (cursor?.index ?? '0') && transBuf === (cursor?.transBuf ?? '')) {
    throw new WebRequestError('decode', 'QQ 频道成员分页游标未更新');
  }
  return { items, next: { index, transBuf } };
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
