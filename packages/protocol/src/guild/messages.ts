/**
 * QQ 频道文字子频道的消息读取。
 *
 * 网页在 `/g/<频道>/text/<子频道>` 下用 `cmd0x907e` 拉消息：每条 `rpt_msgs`
 * 是一个 base64 的 protobuf `Msg`（head / body / ext_info），这里的 schema 按
 * 网页打包代码里的 group_pro 定义整理。
 *
 * 与普通群消息不同，频道的富文本元素还多出 `common_elem`（serviceType 45
 * 是 markdown、46 是内联键盘等），正文渲染由调用方决定，这里只负责解出结构与
 * 可直连的媒体地址。
 */

import { decode, message, type ProtoMessage } from '../protobuf';
import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { isRecord } from './records';

// ─────────────────────────── protobuf ───────────────────────────

const textElem: ProtoMessage = message([
  { name: 'str', tag: 1, type: 'bytes' },
  { name: 'link', tag: 2, type: 'string' },
  { name: 'attr6Buf', tag: 3, type: 'bytes' },
  { name: 'attr7Buf', tag: 4, type: 'bytes' },
]);

const faceElem: ProtoMessage = message([
  { name: 'index', tag: 1, type: 'uint32' },
  { name: 'old', tag: 2, type: 'bytes' },
  { name: 'buf', tag: 11, type: 'bytes' },
]);

const onlineImage: ProtoMessage = message([
  { name: 'guid', tag: 1, type: 'bytes' },
  { name: 'filePath', tag: 2, type: 'bytes' },
  { name: 'oldVerSendFile', tag: 3, type: 'bytes' },
]);

const notOnlineImage: ProtoMessage = message([
  { name: 'filePath', tag: 1, type: 'bytes' },
  { name: 'fileLen', tag: 2, type: 'uint32' },
  { name: 'downloadPath', tag: 3, type: 'bytes' },
  { name: 'oldVerSendFile', tag: 4, type: 'bytes' },
  { name: 'imgType', tag: 5, type: 'uint32' },
  { name: 'previewsImage', tag: 6, type: 'bytes' },
  { name: 'picMd5', tag: 7, type: 'bytes' },
  { name: 'picHeight', tag: 8, type: 'uint32' },
  { name: 'picWidth', tag: 9, type: 'uint32' },
  { name: 'resId', tag: 10, type: 'string' },
  { name: 'flag', tag: 11, type: 'bytes' },
  { name: 'thumbUrl', tag: 12, type: 'string' },
  { name: 'original', tag: 13, type: 'uint32' },
  { name: 'bigUrl', tag: 14, type: 'string' },
  { name: 'origUrl', tag: 15, type: 'string' },
  { name: 'bizType', tag: 16, type: 'uint32' },
  { name: 'index', tag: 18, type: 'uint32' },
  { name: 'thumbWidth', tag: 21, type: 'uint32' },
  { name: 'thumbHeight', tag: 22, type: 'uint32' },
  { name: 'fileId', tag: 23, type: 'uint32' },
  { name: 'x400Url', tag: 26, type: 'string' },
  { name: 'x400Width', tag: 27, type: 'uint32' },
  { name: 'x400Height', tag: 28, type: 'uint32' },
]);

const customFace: ProtoMessage = message([
  { name: 'guid', tag: 1, type: 'bytes' },
  { name: 'filePath', tag: 2, type: 'string' },
  { name: 'shortcut', tag: 3, type: 'string' },
  { name: 'fileId', tag: 7, type: 'uint32' },
  { name: 'md5', tag: 12, type: 'bytes' },
  { name: 'thumbUrl', tag: 13, type: 'string' },
  { name: 'bigUrl', tag: 14, type: 'string' },
  { name: 'origUrl', tag: 15, type: 'string' },
  { name: 'imageType', tag: 17, type: 'uint32' },
  { name: 'index', tag: 18, type: 'uint32' },
  { name: 'width', tag: 19, type: 'uint32' },
  { name: 'height', tag: 20, type: 'uint32' },
  { name: 'origin', tag: 21, type: 'uint32' },
]);

const marketFace: ProtoMessage = message([
  { name: 'faceName', tag: 1, type: 'bytes' },
  { name: 'itemType', tag: 2, type: 'uint32' },
  { name: 'faceInfo', tag: 3, type: 'uint32' },
  { name: 'faceId', tag: 4, type: 'bytes' },
  { name: 'tabId', tag: 5, type: 'uint32' },
  { name: 'subType', tag: 6, type: 'uint32' },
  { name: 'key', tag: 7, type: 'bytes' },
  { name: 'param', tag: 8, type: 'bytes' },
  { name: 'mediaType', tag: 9, type: 'uint32' },
  { name: 'imageWidth', tag: 10, type: 'uint32' },
  { name: 'imageHeight', tag: 11, type: 'uint32' },
  { name: 'pbReserve', tag: 13, type: 'bytes' },
]);

const commonElem: ProtoMessage = message([
  { name: 'serviceType', tag: 1, type: 'uint32' },
  { name: 'pbElem', tag: 2, type: 'bytes' },
  { name: 'businessType', tag: 3, type: 'uint32' },
]);

const arkApp: ProtoMessage = message([
  { name: 'appName', tag: 1, type: 'string' },
  { name: 'appVersion', tag: 2, type: 'string' },
  { name: 'appView', tag: 3, type: 'string' },
  { name: 'appShareUrl', tag: 4, type: 'string' },
  { name: 'appPackage', tag: 5, type: 'string' },
  { name: 'meta', tag: 6, type: 'bytes' },
]);

/** 引用回复的来源消息：正文（`bytes_src_msg`）是另一条 `Msg`。 */
const srcMsg: ProtoMessage = message([
  { name: 'origSeq', tag: 1, type: 'uint32' },
  { name: 'senderUin', tag: 2, type: 'uint64' },
  { name: 'time', tag: 3, type: 'uint32' },
  { name: 'srcMsg', tag: 4, type: 'bytes' },
]);

const elem: ProtoMessage = message([
  { name: 'text', tag: 1, type: textElem },
  { name: 'face', tag: 2, type: faceElem },
  { name: 'onlineImage', tag: 3, type: onlineImage },
  { name: 'notOnlineImage', tag: 4, type: notOnlineImage },
  { name: 'marketFace', tag: 6, type: marketFace },
  { name: 'customFace', tag: 8, type: customFace },
  { name: 'arkApp', tag: 36, type: arkApp },
  { name: 'reply', tag: 45, type: srcMsg },
  { name: 'commonElem', tag: 53, type: commonElem },
]);

const richText: ProtoMessage = message([
  { name: 'attr', tag: 1, type: 'bytes' },
  { name: 'elems', tag: 2, type: elem, repeated: true },
]);

const messageBody: ProtoMessage = message([
  { name: 'richText', tag: 1, type: richText },
  { name: 'msgContent', tag: 2, type: 'bytes' },
]);

const routingHead: ProtoMessage = message([
  { name: 'guildId', tag: 1, type: 'uint64' },
  { name: 'channelId', tag: 2, type: 'uint64' },
  { name: 'fromUin', tag: 3, type: 'uint64' },
  { name: 'fromTinyId', tag: 4, type: 'uint64' },
  { name: 'guildCode', tag: 5, type: 'uint64' },
  { name: 'fromAppid', tag: 6, type: 'uint64' },
  { name: 'directMessageFlag', tag: 7, type: 'uint32' },
]);

const contentHead: ProtoMessage = message([
  { name: 'msgType', tag: 1, type: 'uint64' },
  { name: 'subType', tag: 2, type: 'uint64' },
  { name: 'random', tag: 3, type: 'uint64' },
  { name: 'msgSeq', tag: 4, type: 'uint64' },
  { name: 'cntSeq', tag: 5, type: 'uint64' },
  { name: 'msgTime', tag: 6, type: 'uint64' },
  { name: 'msgMeta', tag: 7, type: 'bytes' },
]);

const msgHead: ProtoMessage = message([
  { name: 'routingHead', tag: 1, type: routingHead },
  { name: 'contentHead', tag: 2, type: contentHead },
]);

const extInfo: ProtoMessage = message([
  { name: 'fromNick', tag: 1, type: 'bytes' },
  { name: 'guildName', tag: 2, type: 'bytes' },
  { name: 'channelName', tag: 3, type: 'bytes' },
  { name: 'visibility', tag: 4, type: 'uint32' },
  { name: 'nameType', tag: 7, type: 'uint32' },
  { name: 'memberName', tag: 8, type: 'bytes' },
  { name: 'timestamp', tag: 9, type: 'uint32' },
  { name: 'fromAvatar', tag: 15, type: 'bytes' },
]);

const guildMsg: ProtoMessage = message([
  { name: 'head', tag: 1, type: msgHead },
  { name: 'body', tag: 3, type: messageBody },
  { name: 'extInfo', tag: 4, type: extInfo },
]);

// ─────────────────────────── 解码 ───────────────────────────

/** 正文片段：文字/@、系统表情、图片、商城表情、markdown、卡片等。 */
export type GuildMessageSegment =
  | { type: 'text'; text: string }
  /** `name` 仅新版系统表情（serviceType=33）会带，形如 `/菜旺`。 */
  | { type: 'face'; id: number; name?: string }
  | { type: 'image'; url: string; width: number; height: number }
  | { type: 'markdown'; content: string }
  | { type: 'card'; title: string; url: string }
  | { type: 'unsupported'; label: string };

export interface GuildMessageQuote {
  /** 被引用消息的发送者昵称（来源消息内嵌的 ext_info）。 */
  author: string;
  /** 被引用消息的纯文本摘要。 */
  text: string;
  /** 被引用消息的序号，用于在已加载列表里定位原消息。 */
  msgSeq: string | null;
}

export interface GuildMessageView {
  /** 同一频道内用 msgSeq 唯一标识一条消息。 */
  id: string;
  seq: string | null;
  /** 发送时间（毫秒）。 */
  time: number | null;
  author: string;
  /** `avatarMeta` 解析后的头像地址，无法解析时为空串。 */
  avatarUrl: string;
  /** 频道成员名优先，缺省回退到 QQ 昵称。 */
  memberName: string;
  senderTinyId: string;
  content: GuildMessageSegment[];
  quote: GuildMessageQuote | null;
  /** 服务端 visibility：0 正常，1 已删除，2 已撤回。 */
  visibility: number;
  /** 3841 是频道系统消息。 */
  system: boolean;
}

const utf8 = new TextDecoder();
const AVATAR_META_HOST = 'https://thirdqq.qlogo.cn/g?b=oidb';

function text(value: unknown): string {
  return value instanceof Uint8Array ? utf8.decode(value) : typeof value === 'string' ? value : '';
}

function num(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : typeof value === 'number' ? value : 0;
}

function id(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  return typeof value === 'string' ? value : '';
}

/**
 * 头像元数据形如 `0#<userKey>#<sizeFlag>#<timestamp>`，userKey 本身可能带
 * `&kti=...`（qlogo 的缓存令牌，必须原样保留）。type=0 走 qlogo，type=1 走
 * 频道 profile CDN；其余类型不拼 URL。
 */
function avatarUrl(meta: string, size = 140): string {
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
  return `${AVATAR_META_HOST}&k=${key}&s=${size}&t=${timestamp}`;
}

/** 频道内联图片统一走 `gchatpic_new`，file_path 可能是 32 位 MD5 或带扩展名。 */
function imageUrl(filePath: string): string {
  const base = filePath.trim().replace(/\.(jpg|jpeg|png|gif|webp|bmp)$/i, '');
  if (!/^[0-9A-Za-z]{16,64}$/.test(base)) return '';
  return `https://gchat.qpic.cn/gchatpic_new/0/0-0-${base}/0`;
}

function segmentsOf(
  elems: unknown[],
  quote: { value: GuildMessageQuote | null },
): GuildMessageSegment[] {
  const out: GuildMessageSegment[] = [];
  for (const raw of elems) {
    if (!isRecord(raw)) continue;
    if (raw.text) {
      const value = text((raw.text as Record<string, unknown>).str);
      if (value) out.push({ type: 'text', text: value });
      continue;
    }
    if (raw.face) {
      out.push({ type: 'face', id: num((raw.face as Record<string, unknown>).index) });
      continue;
    }
    const image = raw.notOnlineImage ?? raw.onlineImage;
    if (isRecord(image)) {
      const path =
        text(image.filePath) || (typeof image.filePath === 'string' ? image.filePath : '');
      const url = imageUrl(path);
      const width = num(image.picWidth ?? image.thumbWidth);
      const height = num(image.picHeight ?? image.thumbHeight);
      if (url) out.push({ type: 'image', url, width, height });
      else out.push({ type: 'unsupported', label: '[图片]' });
      continue;
    }
    if (raw.customFace) {
      const face = raw.customFace as Record<string, unknown>;
      const url = imageUrl(typeof face.filePath === 'string' ? face.filePath : text(face.filePath));
      if (url) out.push({ type: 'image', url, width: num(face.width), height: num(face.height) });
      else out.push({ type: 'unsupported', label: '[表情]' });
      continue;
    }
    if (raw.marketFace) {
      out.push({ type: 'unsupported', label: '[商城表情]' });
      continue;
    }
    if (raw.reply) {
      const source = raw.reply as Record<string, unknown>;
      const bytes = source.srcMsg;
      if (bytes instanceof Uint8Array) {
        const inner = decodeMessage(bytes, 0);
        if (inner) {
          quote.value = {
            author: inner.memberName || inner.author,
            text: inner.content
              .map((part) =>
                part.type === 'text' ? part.text : part.type === 'face' ? '[表情]' : '',
              )
              .join('')
              .trim(),
            msgSeq: inner.seq,
          };
        }
      }
      continue;
    }
    if (raw.commonElem) {
      const common = raw.commonElem as Record<string, unknown>;
      const serviceType = num(common.serviceType);
      const body = common.pbElem;
      // 45 = markdown（机器人卡片），内容就是一段 markdown 文本。
      if (serviceType === 45 && body instanceof Uint8Array) {
        const markdown = decodeMarkdown(body);
        if (markdown) out.push({ type: 'markdown', content: markdown });
        continue;
      }
      // 33 = 新版系统表情：pbElem 里是 faceId(index) + 表情名(text，形如 `/菜旺`)。
      if (serviceType === 33 && body instanceof Uint8Array) {
        const face = decodeNewSysFace(body);
        if (face) {
          out.push({ type: 'face', id: face.id, ...(face.name ? { name: face.name } : {}) });
          continue;
        }
      }
      // 46 = 内联键盘；其余服务类型先降级成提示，避免把原始字节塞进正文。
      if (serviceType === 46) out.push({ type: 'unsupported', label: '[交互消息]' });
      continue;
    }
    if (raw.arkApp) {
      const ark = raw.arkApp as Record<string, unknown>;
      const meta = typeof ark.meta === 'string' ? ark.meta : text(ark.meta);
      const parsed = parseArk(meta);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

/** `MsgElemInfo_servtype33`：index=1、text=2（表情名，形如 `/菜旺`）。 */
function decodeNewSysFace(body: Uint8Array): { id: number; name: string } | null {
  try {
    const decoded = decode(
      message([
        { name: 'index', tag: 1, type: 'uint32' },
        { name: 'text', tag: 2, type: 'bytes' },
      ]),
      body,
    );
    const id = num(decoded.index);
    return id > 0 ? { id, name: text(decoded.text) } : null;
  } catch {
    return null;
  }
}

function decodeMarkdown(body: Uint8Array): string {
  // pbElem 是 `MsgElemInfo_servtype45`：markdown 正文在 tag 1。
  const decoded = decode(message([{ name: 'content', tag: 1, type: 'string' }]), body);
  return typeof decoded.content === 'string' ? decoded.content : '';
}

function parseArk(meta: string): GuildMessageSegment | null {
  if (!meta) return null;
  try {
    const value: unknown = JSON.parse(meta);
    if (!isRecord(value)) return null;
    const detail = isRecord(value.meta)
      ? (value.meta as Record<string, unknown>).detail
      : undefined;
    const record = isRecord(detail) ? detail : undefined;
    const title = typeof record?.title === 'string' ? record.title : '';
    const desc = typeof record?.desc === 'string' ? record.desc : '';
    const url = typeof record?.link === 'string' ? record.link : '';
    if (!title && !desc) return null;
    return { type: 'card', title: title || desc, url };
  } catch {
    return null;
  }
}

function decodeMessage(bytes: Uint8Array, depth: number): GuildMessageView | null {
  if (depth > 2) return null;
  let decoded: Record<string, unknown>;
  try {
    decoded = decode(guildMsg, bytes);
  } catch {
    return null;
  }
  const head = isRecord(decoded.head) ? decoded.head : undefined;
  const routing = head && isRecord(head.routingHead) ? head.routingHead : undefined;
  const content = head && isRecord(head.contentHead) ? head.contentHead : undefined;
  if (!routing || !content) return null;
  const ext = isRecord(decoded.extInfo) ? decoded.extInfo : {};
  const body = isRecord(decoded.body) ? decoded.body : undefined;
  const rich = body && isRecord(body.richText) ? body.richText : undefined;
  const quote: { value: GuildMessageQuote | null } = { value: null };
  const elems = rich && Array.isArray(rich.elems) ? rich.elems : [];
  const segments = segmentsOf(elems, quote);
  const seconds = num(content.msgTime);
  return {
    id: id(content.msgSeq) || `${id(content.random)}`,
    seq: id(content.msgSeq) || null,
    time: seconds > 0 ? seconds * 1000 : null,
    author: text(ext.fromNick),
    avatarUrl: avatarUrl(text(ext.fromAvatar)),
    memberName: text(ext.memberName) || text(ext.fromNick),
    senderTinyId: id(routing.fromTinyId) || id(routing.fromUin),
    content: segments,
    quote: quote.value,
    visibility: num(ext.visibility),
    system: num(content.msgType) === 3841,
  };
}

/** 把 base64 的 `rpt_msgs` 条目解成界面可直接渲染的消息。 */
export function decodeGuildMessage(value: string): GuildMessageView | null {
  if (!value) return null;
  try {
    return decodeMessage(new Uint8Array(Buffer.from(value, 'base64')), 0);
  } catch {
    return null;
  }
}

// ─────────────────────────── 拉取 ───────────────────────────

/** 网页拉消息走 `cmd0x907e`，一次最多几十条。 */
const MESSAGE_METHOD = 'cmd0x907e.Cmd0x907e/HandleProcess';
const PAGE_SIZE = 20;

export interface GuildMessagePage {
  /** 按 seq 升序，便于界面从上到下阅读。 */
  items: GuildMessageView[];
  /** 继续往前翻时用作 `endSeq`；为空表示已经到最早一条。 */
  next: { endSeq: string } | null;
}

/**
 * 读取一个文字子频道最新（或更早）的一页消息。
 *
 * 不传游标时取最新一页；传 `endSeq` 时以它为终点继续向前翻。网页用
 * `pull_direction: 2` + `begin_seq/end_seq`，这里保持同样的语义，避免被当成
 * 增量推送拉取。
 */
export async function getGuildMessages(
  credential: GuildWebCredential,
  target: { guild: string; channelId: string },
  cursor?: { endSeq: string },
  signal?: AbortSignal,
): Promise<GuildMessagePage> {
  if (!/^\d+$/.test(target.channelId)) throw new TypeError('QQ 频道子频道 ID 必须是数字字符串');
  const { guildId, referer } = guildPageTarget(target.guild);
  if (!guildId) throw new TypeError('QQ 频道消息需要内部频道 ID，不能用频道短号');
  const endSeq = cursor?.endSeq ?? '';
  if (endSeq && !/^\d+$/.test(endSeq)) throw new TypeError('QQ 频道消息游标必须是数字');
  const data = await requestGuildRpc(credential, MESSAGE_METHOD, {
    referer: `${referer}/text/${target.channelId}`,
    queryFlag: 'msg=1',
    oidb: { uint32_service_type: 1 },
    body: {
      get_channel_msg_req: {
        with_version_flag: 0,
        pull_direction: 2,
        rpt_channel_params: [
          {
            guild_id: guildId,
            channel_id: target.channelId,
            begin_seq: endSeq || '0',
            end_seq: '0',
            rpt_version: ['0'],
          },
        ],
        direct_message_flag: 0,
      },
      batch_msg_event_filter: 1,
    },
    signal,
  });
  const rsp = isRecord(data.channel_msg_rsp) ? data.channel_msg_rsp : undefined;
  const channel = Array.isArray(rsp?.rpt_channel_msg)
    ? rsp.rpt_channel_msg.find(
        (row) =>
          isRecord(row) &&
          String(row.channel_id) === target.channelId &&
          Array.isArray(row.rpt_msgs),
      )
    : undefined;
  const rows: unknown[] =
    isRecord(channel) && Array.isArray(channel.rpt_msgs) ? channel.rpt_msgs : [];
  const decoded = rows.flatMap((row) => {
    const message = typeof row === 'string' ? decodeGuildMessage(row) : null;
    return message ? [message] : [];
  });
  decoded.sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const oldest = decoded[0]?.seq ?? null;
  return {
    items: decoded,
    next: decoded.length >= PAGE_SIZE && oldest && oldest !== '0' ? { endSeq: oldest } : null,
  };
}
