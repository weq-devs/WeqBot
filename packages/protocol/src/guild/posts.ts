import { WebRequestError } from '../web/http';
import type { GuildFeed } from './feeds';
import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { isRecord, readGuildItems } from './records';

const READER = 'commreader.ComReader';

export interface GuildPostTarget {
  guildId: string;
  feedId: string;
  channelId?: string;
  authorTinyId?: string;
  /** 帖子的 Unix 秒时间戳。 */
  createTime?: string;
}

export interface GuildPostDetail {
  feed: GuildFeed;
  loginUser: Record<string, unknown> | null;
  raw: Record<string, unknown>;
}

export interface GuildPostCommentCursor {
  readonly guildId: string;
  readonly feedId: string;
  readonly attchInfo: string;
}

export interface GuildPostReplyCursor {
  readonly guildId: string;
  readonly feedId: string;
  readonly commentId: string;
  readonly attachInfo: string;
  /** 上一批回复的 ID，包括评论自带的首批回复。 */
  readonly previousIds: readonly string[];
}

export interface GuildPostReply extends Record<string, unknown> {
  id: string;
}

export interface GuildPostComment {
  id: string;
  replies: GuildPostReply[];
  replyCount: number | null;
  nextReplyPage: GuildPostReplyCursor | null;
  raw: Record<string, unknown>;
}

export interface GuildPostCommentPage {
  items: GuildPostComment[];
  totalCount: number | null;
  next: GuildPostCommentCursor | null;
}

export interface GuildPostReplyPage {
  items: GuildPostReply[];
  totalCount: number | null;
  next: GuildPostReplyCursor | null;
}

export function postReferer({
  guildId,
  feedId,
  channelId,
  authorTinyId,
  createTime,
}: GuildPostTarget) {
  if (!/^\d+$/.test(guildId) || !feedId.trim()) {
    throw new TypeError('QQ 频道帖子需要内部频道 ID 和帖子 ID');
  }
  if ([channelId, authorTinyId, createTime].some((id) => id !== undefined && !/^\d+$/.test(id))) {
    throw new TypeError('QQ 频道帖子的子频道 ID、作者 tinyId 和时间戳必须是数字字符串');
  }
  const path = `${guildPageTarget(guildId).referer}/post/${encodeURIComponent(feedId)}`;
  return channelId ? `${path}?subc=${channelId}` : path;
}

function hasPostItemId(
  row: Record<string, unknown>,
): row is Record<string, unknown> & { id: string } {
  return typeof row.id === 'string' && row.id !== '';
}

function continuation(value: unknown, field: string, previous?: string): string {
  if (typeof value !== 'string' || value === '' || value === previous) {
    throw new WebRequestError('decode', `QQ 频道响应字段 ${field} 缺少有效的续页游标`);
  }
  return value;
}

function readReplies(value: unknown, field: string): GuildPostReply[] {
  const rows = readGuildItems(value, field);
  if (!rows.every(hasPostItemId)) {
    throw new WebRequestError('decode', `QQ 频道响应字段 ${field} 的回复缺少 id`);
  }
  return rows;
}

export async function getGuildPostDetail(
  credential: GuildWebCredential,
  post: GuildPostTarget,
  signal?: AbortSignal,
): Promise<GuildPostDetail> {
  const referer = postReferer(post);
  const data = await requestGuildRpc(credential, `${READER}/GetFeedDetail`, {
    namespace: 'qchannel',
    referer,
    oidb: { uint32_service_type: 6 },
    body: {
      feedId: post.feedId,
      userId: post.authorTinyId,
      createTime: post.createTime,
      from: 2,
      detail_type: 1,
      channelSign: { guild_id: post.guildId, channel_id: post.channelId },
      extInfo: {
        mapInfo: [
          { key: 'qc-tabid', value: 'ark' },
          { key: 'qc-pageid', value: 'pc' },
        ],
      },
    },
    signal,
  });
  if (!isRecord(data.feed) || !hasPostItemId(data.feed)) {
    throw new WebRequestError('decode', 'QQ 频道帖子详情缺少 feed.id');
  }
  return {
    feed: data.feed,
    loginUser: isRecord(data.loginUser) ? data.loginUser : null,
    raw: data,
  };
}

/** 读取顶层评论和每条评论随附的首批回复。 */
export async function getGuildPostCommentPage(
  credential: GuildWebCredential,
  post: GuildPostTarget,
  cursor?: GuildPostCommentCursor,
  signal?: AbortSignal,
): Promise<GuildPostCommentPage> {
  const referer = postReferer(post);
  const { guildId, feedId } = post;
  if (cursor && (cursor.guildId !== guildId || cursor.feedId !== feedId)) {
    throw new TypeError('QQ 频道评论游标与帖子不匹配');
  }
  const attchInfo = cursor?.attchInfo ?? '';
  const data = await requestGuildRpc(credential, `${READER}/GetFeedComments`, {
    namespace: 'qchannel',
    referer,
    oidb: { uint32_service_type: 6 },
    body: {
      feedId,
      userId: post.authorTinyId,
      listNum: 20,
      from: 1,
      src: 0,
      attchInfo,
      needInsertCommentID: '',
      needInsertReplyID: '',
      channelSign: { guild_id: guildId },
      extInfo: {
        mapInfo: [
          { key: 'qc-tabid', value: '' },
          { key: 'qc-pageid', value: '' },
        ],
      },
      rankingType: 1,
      replyListNum: 1,
    },
    signal,
  });
  const items = readGuildItems(data.vecComment, 'vecComment').map((row): GuildPostComment => {
    if (!hasPostItemId(row)) throw new WebRequestError('decode', 'QQ 频道评论缺少 id');
    const replies = readReplies(row.vecReply, 'vecReply');
    const nextReplyPage =
      row.nextPageReply === true || row.nextPageReply === 1
        ? {
            guildId,
            feedId,
            commentId: row.id,
            attachInfo: continuation(row.attachInfo, 'vecComment[].attachInfo'),
            previousIds: replies.map((reply) => reply.id),
          }
        : null;
    return {
      id: row.id,
      replies,
      replyCount: typeof row.replyCount === 'number' ? row.replyCount : null,
      nextReplyPage,
      raw: row,
    };
  });
  const finished =
    data.isFinish === true ||
    data.isFinish === 1 ||
    (items.length === 0 && data.isFinish == null && !data.attchInfo);
  return {
    items,
    totalCount: typeof data.totalNum === 'number' ? data.totalNum : null,
    next: finished
      ? null
      : { guildId, feedId, attchInfo: continuation(data.attchInfo, 'attchInfo', attchInfo) },
  };
}

/** 首次传入评论的 nextReplyPage，之后传入上一批回复的 next。 */
export async function getGuildPostReplyPage(
  credential: GuildWebCredential,
  post: GuildPostTarget,
  cursor: GuildPostReplyCursor,
  signal?: AbortSignal,
): Promise<GuildPostReplyPage> {
  const referer = postReferer(post);
  const { guildId, feedId } = post;
  if (cursor.guildId !== guildId || cursor.feedId !== feedId) {
    throw new TypeError('QQ 频道回复游标与帖子不匹配');
  }
  const { attachInfo, commentId, previousIds } = cursor;
  const data = await requestGuildRpc(credential, `${READER}/GetNextPageReplies`, {
    namespace: 'qchannel',
    referer,
    oidb: { uint32_service_type: 2 },
    body: {
      comment_id: commentId,
      attach_info: attachInfo,
      feed_id: feedId,
      guild_id: guildId,
      channel_id: post.channelId,
    },
    signal,
  });
  const rows = readReplies(data.replies, 'replies');
  const seen = new Set(previousIds);
  const items = rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  return {
    items,
    totalCount: typeof data.total_reply_count === 'number' ? data.total_reply_count : null,
    next:
      data.has_more === true || data.has_more === 1
        ? {
            guildId,
            feedId,
            commentId,
            attachInfo: continuation(data.attach_info, 'attach_info', attachInfo),
            previousIds: [...new Set(rows.map((row) => row.id))],
          }
        : null,
  };
}
