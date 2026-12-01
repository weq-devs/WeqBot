import { encode, message } from '../protobuf';
import { WebRequestError } from '../web/http';
import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import type { GuildUploadedImage } from './images';
import { getGuildInfo } from './info';
import {
  type GuildPostComment,
  type GuildPostDetail,
  type GuildPostReply,
  type GuildPostTarget,
  postReferer,
} from './posts';
import { isRecord } from './records';

const WRITER = 'commwriter.ComWriter';
const SHARE_FEED = message([{ name: 'feedId', tag: 1, type: 'string' }]);

export type GuildPostContent =
  | { type: 'text'; text: string }
  | { type: 'mention'; tinyId: string; nickname: string }
  | { type: 'face'; id: string };

export interface GuildPostBody {
  contents: readonly GuildPostContent[];
  images?: readonly GuildUploadedImage[];
}

export interface GuildPostDraft extends GuildPostBody {
  guildId: string;
  channelId?: string;
  authorTinyId: string;
  aiDeclaration?: boolean;
}

/** 使用调用方当前 QQ 会话的签名能力，返回 x-turing-signature 的值。 */
export type GuildWriteSigner = (request: {
  /** 例如 trpc.qchannel.commwriter.ComWriter/PublishFeed。 */
  method: string;
  body: string;
  signal?: AbortSignal | undefined;
}) => string | Promise<string>;

export interface GuildWriteOptions {
  sign: GuildWriteSigner;
  signal?: AbortSignal;
}

function encodeContents(contents: readonly GuildPostContent[]) {
  return contents.map((content) => {
    switch (content.type) {
      case 'text':
        return { type: 1, text_content: { text: content.text } };
      case 'mention':
        if (!/^\d+$/.test(content.tinyId)) throw new TypeError('QQ 频道 @ 需要有效的 tinyId');
        return {
          type: 2,
          pattern_id: content.tinyId,
          at_content: { type: 1, user: { id: content.tinyId, nick: content.nickname } },
        };
      case 'face':
        if (!/^\d+$/.test(content.id)) throw new TypeError('QQ 系统表情需要有效的 QSid');
        return {
          type: 4,
          pattern_id: content.id,
          emoji_content: { type: '1', id: content.id },
        };
      default:
        throw new TypeError('QQ 频道内容片段类型无效');
    }
  });
}

async function signedWrite(
  credential: GuildWebCredential,
  method: string,
  body: Record<string, unknown>,
  referer: string,
  serviceType: number,
  { sign, signal }: GuildWriteOptions,
): Promise<Record<string, unknown>> {
  signal?.throwIfAborted();
  const rpc = `${WRITER}/${method}`;
  const serialized = JSON.stringify(body);
  const signature = await sign({ method: `trpc.qchannel.${rpc}`, body: serialized, signal });
  if (!signature || /[^\x21-\x7e]/.test(signature)) {
    throw new TypeError('QQ 频道写入需要有效的 x-turing-signature');
  }
  return requestGuildRpc(credential, rpc, {
    namespace: 'qchannel',
    bareUin: true,
    body: serialized,
    oidb: { uint32_service_type: serviceType },
    referer,
    signature,
    signal,
  });
}

export async function publishGuildPost(
  credential: GuildWebCredential,
  draft: GuildPostDraft,
  options: GuildWriteOptions,
): Promise<Record<string, unknown>> {
  const { guildId, authorTinyId, images = [] } = draft;
  if (!/^\d+$/.test(guildId) || !/^\d+$/.test(authorTinyId)) {
    throw new TypeError('QQ 频道发帖需要内部频道 ID 和作者 tinyId');
  }
  if (!draft.contents.length && !images.length) throw new TypeError('QQ 频道帖子内容不能为空');
  const contents = { contents: encodeContents(draft.contents) };
  const channelId =
    draft.channelId ??
    (await getGuildInfo(credential, guildId, options.signal)).defaultPostChannelId;
  if (!channelId || !/^\d+$/.test(channelId) || channelId === '0') {
    throw new TypeError('QQ 频道发帖需要有效的子频道 ID，当前频道也可以提供默认发帖子频道');
  }
  const feed = {
    createTime: String(Math.floor(Date.now() / 1000)),
    poster: { id: authorTinyId },
    channelInfo: { sign: { guild_id: guildId, channel_id: channelId } },
    contents,
    images: images.map(({ taskId, width, height, url }, index) => ({
      task_id: taskId,
      width,
      height,
      picUrl: url,
      picId: taskId,
      display_index: index,
    })),
    videos: [],
    title: {},
    feedType: 1,
    feed_risk_info: {
      declaration_type: draft.aiDeclaration ? 1 : 0,
      icon_url: '',
      risk_content: '',
    },
  };
  return signedWrite(
    credential,
    'PublishFeed',
    {
      feed,
      jsonFeed: JSON.stringify(feed),
      client_content: {
        clientImageContents: images.map(({ taskId, url }) => ({ task_id: taskId, url })),
        clientVideoContents: [],
      },
    },
    guildPageTarget(guildId).referer,
    10,
    options,
  );
}

function commentContext(detail: GuildPostDetail, content: GuildPostBody) {
  const { feed, loginUser } = detail;
  const { channelInfo, poster, createTime } = feed;
  const sign = isRecord(channelInfo) ? channelInfo.sign : undefined;
  if (
    !isRecord(sign) ||
    typeof sign.guild_id !== 'string' ||
    !isRecord(poster) ||
    typeof poster.id !== 'string' ||
    typeof createTime !== 'string'
  ) {
    throw new TypeError('QQ 频道评论需要包含频道、作者和时间的帖子详情');
  }
  if (!isRecord(loginUser) || typeof loginUser.id !== 'string' || !/^\d+$/.test(loginUser.id)) {
    throw new TypeError('QQ 频道评论需要帖子详情中的当前登录用户');
  }
  const referer = postReferer({
    guildId: sign.guild_id,
    feedId: feed.id,
    ...(typeof sign.channel_id === 'string' ? { channelId: sign.channel_id } : {}),
    authorTinyId: poster.id,
    createTime,
  });
  const images = content.images?.map(({ url }) => ({ picUrl: url })) ?? [];
  if (images.length > 1) throw new TypeError('QQ 频道网页评论和回复支持一张图片');
  if (!content.contents.length && !images.length) throw new TypeError('QQ 频道评论内容不能为空');
  return {
    referer,
    loginUser,
    feed: { id: feed.id, poster: { id: poster.id }, createTime, channelInfo },
    json: JSON.stringify({
      contents: encodeContents(content.contents),
      ...(images.length ? { images } : {}),
    }),
    source: {
      from: 1,
      src: 0,
      extInfo: {
        mapInfo: [
          { key: 'qc-tabid', value: '' },
          { key: 'qc-pageid', value: '' },
        ],
      },
    },
  };
}

export async function createGuildPostComment(
  credential: GuildWebCredential,
  detail: GuildPostDetail,
  content: GuildPostBody,
  options: GuildWriteOptions,
): Promise<Record<string, unknown>> {
  const { referer, loginUser, feed, json, source } = commentContext(detail, content);
  return signedWrite(
    credential,
    'DoComment',
    {
      commentType: 1,
      comment: { postUser: loginUser },
      jsonComment: json,
      feed,
      ...source,
    },
    referer,
    8,
    options,
  );
}

export interface GuildPostReplyDraft extends GuildPostBody {
  comment: GuildPostComment;
  targetReply?: GuildPostReply;
}

export async function createGuildPostReply(
  credential: GuildWebCredential,
  detail: GuildPostDetail,
  draft: GuildPostReplyDraft,
  options: GuildWriteOptions,
): Promise<Record<string, unknown>> {
  const { referer, loginUser, json, source } = commentContext(detail, draft);
  const { comment, targetReply } = draft;
  const targetUser = (targetReply ?? comment.raw).postUser;
  if (!isRecord(targetUser) || typeof targetUser.id !== 'string' || !targetUser.id) {
    throw new TypeError('QQ 频道回复需要评论或目标回复的作者');
  }
  return signedWrite(
    credential,
    'DoReply',
    {
      replyType: 1,
      comment: comment.raw,
      reply: {
        ...(targetReply ? { targetReplyID: targetReply.id } : {}),
        targetUser,
        postUser: loginUser,
      },
      jsonReply: json,
      feed: detail.feed,
      ...source,
    },
    referer,
    8,
    options,
  );
}

export async function setGuildPostLiked(
  credential: GuildWebCredential,
  post: GuildPostTarget,
  liked: boolean,
  signal?: AbortSignal,
): Promise<void> {
  await requestGuildRpc(credential, `${WRITER}/DoFeedPrefer5`, {
    namespace: 'qchannel',
    bareUin: true,
    allowEmptyData: true,
    referer: postReferer(post),
    body: {
      feed_id: post.feedId,
      action: liked ? 1 : 3,
      extInfo: {
        mapInfo: [
          { key: 're_page_id', value: '' },
          { key: 're_sgrp_pg_forum_type', value: '' },
          { key: 'page_id', value: 'pg_sgrp_forum_detail' },
        ],
      },
    },
    signal,
  });
}

export async function getGuildPostShareUrl(
  credential: GuildWebCredential,
  post: GuildPostTarget,
  signal?: AbortSignal,
): Promise<string> {
  const data = await requestGuildRpc(
    credential,
    'channel_share_svr.ChannelShareURLSvr/GetShareURL10',
    {
      bareUin: true,
      referer: postReferer(post),
      body: {
        guildId: post.guildId,
        businessParam: {
          businessType: 2,
          businessParam: Buffer.from(encode(SHARE_FEED, { feedId: post.feedId })).toString(
            'base64',
          ),
        },
        urlParams: [{ key: 'platformSource', value: 'web' }],
        isShortLink: true,
      },
      signal,
    },
  );
  const url = data.url || data.short_url;
  if (typeof url !== 'string' || !URL.canParse(url) || new URL(url).protocol !== 'https:') {
    throw new WebRequestError('decode', 'QQ 频道帖子分享缺少有效的 URL');
  }
  return url;
}
