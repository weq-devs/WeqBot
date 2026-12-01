import { WebRequestError } from '../web/http';
import { type GuildWebCredential, requestGuildRpc } from './http';
import { isRecord, readGuildItems } from './records';

export type GuildDynamicTab = 'hot' | 'latest';

export interface GuildDynamicCursor {
  readonly tab: GuildDynamicTab;
  readonly sessionId: string;
  readonly refreshNum: number;
}

export interface GuildRecommendationCursor {
  /** 服务端提供时原样带回，空串表示按网页方式继续取一批。 */
  readonly cookies: string;
}

export interface GuildFeedSummary extends Record<string, unknown> {
  id: string;
  title?: string | null;
}

export interface GuildChannelRecommendation extends Record<string, unknown> {
  guild_id: string;
  guild_name?: string | null;
}

export interface GuildRecommendationItem extends Record<string, unknown> {
  item_type: number;
  feed?: GuildFeedSummary | null;
  content_recommend_guild?: GuildChannelRecommendation | null;
}

const DYNAMIC_TAB = { hot: 1, latest: 2 } as const;

function isRecommendationItem(item: Record<string, unknown>): item is GuildRecommendationItem {
  const feed = item.feed;
  const guild = item.content_recommend_guild;
  return (
    typeof item.item_type === 'number' &&
    (feed == null ||
      (isRecord(feed) &&
        typeof feed.id === 'string' &&
        (feed.title == null || typeof feed.title === 'string'))) &&
    (guild == null ||
      (isRecord(guild) &&
        typeof guild.guild_id === 'string' &&
        (guild.guild_name == null || typeof guild.guild_name === 'string')))
  );
}

function recommendationItems(data: Record<string, unknown>): GuildRecommendationItem[] {
  const items = readGuildItems(data.recommend_list, 'recommend_list');
  if (!items.every(isRecommendationItem)) {
    throw new WebRequestError('decode', 'QQ 频道推荐项格式无效');
  }
  return items;
}

/** 首页「热门」或「最新」的一页。两种标签各自使用服务端给出的续页状态。 */
export async function getGuildDynamicPage(
  credential: GuildWebCredential,
  tab: GuildDynamicTab,
  cursor?: GuildDynamicCursor,
  signal?: AbortSignal,
): Promise<{ items: GuildRecommendationItem[]; next: GuildDynamicCursor | null }> {
  if (cursor && cursor.tab !== tab) throw new TypeError('QQ 频道帖子游标与标签不匹配');
  const refreshNum = cursor?.refreshNum ?? 0;
  const data = await requestGuildRpc(
    credential,
    'hot_recommend.HotRecommend/GetDynamicPageRecommend',
    {
      body: {
        sessionId: cursor?.sessionId ?? '',
        direction: 1,
        refreshNum,
        userRecommendType: 0,
        tabType: DYNAMIC_TAB[tab],
      },
      oidb: { uint32_service_type: '0' },
      signal,
    },
  );
  const items = recommendationItems(data);
  if (data.is_end === true) return { items, next: null };
  if (typeof data.session_id !== 'string' || data.session_id === '') {
    throw new WebRequestError('decode', 'QQ 频道帖子缺少续页 session_id');
  }
  return { items, next: { tab, sessionId: data.session_id, refreshNum: refreshNum + 1 } };
}

/** 「发现频道」的一批推荐，可反复传入 next 续载。 */
export async function getGuildRecommendations(
  credential: GuildWebCredential,
  cursor?: GuildRecommendationCursor,
  signal?: AbortSignal,
): Promise<{ items: GuildRecommendationItem[]; next: GuildRecommendationCursor | null }> {
  const data = await requestGuildRpc(credential, 'hot_recommend.HotRecommend/GetContentRecommend', {
    referer: '/explore',
    body: {
      source: { scene_id: 11, bid: 'PC' },
      cookies: cursor?.cookies ?? '',
      direction: 1,
      refresh_num: 0,
      session_id: '',
      busi_info: '',
      visitor_msg: '',
      user_recommend_type: 0,
      navigation_version: '',
    },
    signal,
  });
  const items = recommendationItems(data);
  const cookies = data.cookie ?? data.cookies;
  const next =
    data.is_end === true || items.length === 0
      ? null
      : { cookies: typeof cookies === 'string' ? cookies : '' };
  return { items, next };
}
