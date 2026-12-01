import { WebRequestError } from '../web/http';
import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { readGuildItems } from './records';

const SORT = { hot: 0, published: 1, replied: 2 } as const;
const READER = 'commreader.ComReader';

export type GuildFeedSort = keyof typeof SORT;

export interface GuildFeed extends Record<string, unknown> {
  id: string;
}

export interface GuildTopFeed extends Record<string, unknown> {
  feed_id: string;
}

export interface GuildFeedCursor {
  readonly guild: string;
  readonly channelId: string | undefined;
  readonly sort: GuildFeedSort;
  readonly feedAttchInfo: string;
  /** 上一批返回的 ID，用于过滤相邻页边界的重复帖子。 */
  readonly previousIds: readonly string[];
}

export interface GuildFeedPageOptions {
  /** 省略时读取频道首页，指定时读取该论坛子频道。 */
  channelId?: string;
  /** 频道首页默认热门，论坛子频道默认新发表。 */
  sort?: GuildFeedSort;
  cursor?: GuildFeedCursor;
  signal?: AbortSignal;
}

export interface GuildFeedPage {
  items: GuildFeed[];
  next: GuildFeedCursor | null;
  traceId: string | null;
}

function isGuildFeed(row: Record<string, unknown>): row is GuildFeed {
  return typeof row.id === 'string' && row.id !== '';
}

function isGuildTopFeed(row: Record<string, unknown>): row is GuildTopFeed {
  return typeof row.feed_id === 'string' && row.feed_id !== '';
}

/** 读取频道首页的置顶项。 */
export async function getGuildTopFeeds(
  credential: GuildWebCredential,
  guild: string,
  signal?: AbortSignal,
): Promise<GuildTopFeed[]> {
  const { selector, referer } = guildPageTarget(guild);
  const data = await requestGuildRpc(credential, `${READER}/GetTopFeeds`, {
    namespace: 'qchannel',
    referer,
    oidb: { uint32_service_type: 5, uint32_command: '0x10d8' },
    bareUin: true,
    body: selector,
    signal,
  });
  const items = readGuildItems(data.top_feeds, 'top_feeds');
  if (!items.every(isGuildTopFeed)) {
    throw new WebRequestError('decode', 'QQ 频道置顶项缺少 feed_id');
  }
  return items;
}

/** 读取频道首页或论坛子频道的一页帖子。 */
export async function getGuildFeedPage(
  credential: GuildWebCredential,
  guild: string,
  options: GuildFeedPageOptions = {},
): Promise<GuildFeedPage> {
  const { guildId, selector, referer } = guildPageTarget(guild);
  const {
    channelId,
    cursor,
    signal,
    sort = channelId === undefined ? 'hot' : 'published',
  } = options;
  if (channelId !== undefined && !/^\d+$/.test(channelId)) {
    throw new TypeError('QQ 论坛子频道 ID 必须是数字字符串');
  }
  if (!Object.hasOwn(SORT, sort) || (channelId !== undefined && sort === 'hot')) {
    throw new TypeError('QQ 频道帖子排序无效');
  }
  if (
    cursor &&
    (cursor.guild !== guild || cursor.channelId !== channelId || cursor.sort !== sort)
  ) {
    throw new TypeError('QQ 频道帖子游标与频道、子频道或排序不匹配');
  }
  const fromCursor = cursor?.feedAttchInfo ?? '';
  const data = await requestGuildRpc(
    credential,
    `${READER}/${channelId === undefined ? 'GetGuildFeeds' : 'GetChannelTimelineFeeds'}`,
    {
      namespace: 'qchannel',
      referer,
      oidb: { uint32_service_type: channelId === undefined ? 13 : 10 },
      bareUin: true,
      body: {
        count: 10,
        from: 7,
        feedAttchInfo: fromCursor,
        sortOption: SORT[sort],
        need_top_info: false,
        ...(channelId === undefined
          ? { ...selector, get_type: sort === 'hot' ? 1 : 2, need_channel_list: false }
          : guildId
            ? { channelSign: { guild_id: guildId, channel_id: channelId } }
            : { guild_number: guild, channelSign: { channel_id: channelId } }),
      },
      signal,
    },
  );
  const rows = readGuildItems(data.vecFeed, 'vecFeed');
  if (!rows.every(isGuildFeed)) throw new WebRequestError('decode', 'QQ 频道帖子缺少 id');
  const previousIds = new Set(cursor?.previousIds);
  const items: GuildFeed[] = [];
  const currentIds = new Set<string>();
  for (const row of rows) {
    if (!currentIds.has(row.id) && !previousIds.has(row.id)) items.push(row);
    currentIds.add(row.id);
  }
  const trace = data.traceId || data.trace_id;
  const page = { items, traceId: typeof trace === 'string' ? trace : null };
  const feedAttchInfo = data.feedAttchInfo;
  if (
    data.isFinish === true ||
    data.isFinish === 1 ||
    (rows.length === 0 && data.isFinish == null && !feedAttchInfo)
  ) {
    return { ...page, next: null };
  }
  if (typeof feedAttchInfo !== 'string' || !feedAttchInfo || feedAttchInfo === fromCursor) {
    throw new WebRequestError('decode', 'QQ 频道帖子缺少有效的续页 feedAttchInfo');
  }
  return {
    ...page,
    next: { guild, channelId, sort, feedAttchInfo, previousIds: [...currentIds] },
  };
}
