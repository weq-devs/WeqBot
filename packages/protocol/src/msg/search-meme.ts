/**
 * 梗图搜索（`PicSearchSvr.PullPics`）—— 输入框关键词联想表情。
 *
 * 真实客户端在输入框里打出关联词库里的关键词时，会用这条 raw SSO（不套 OIDB
 * 信封）拉一批推荐图，展示在输入框上方；点一下直接把图当表情发出去。
 *
 * ## 命令形态
 *
 * 抓包（2026-12-08，QQ 3.2.36）确认的最小请求体只有**字段 7 = 关键词**：
 *
 *   `3a 09 e4b88de6988ee799bd`   →   `{ 7: "不明白" }`
 *
 * 真机还会带 uin / 客户端版本串 / zplan 实验标记等（字段 1~5、10~17），实测全部
 * 可省 —— 只发字段 7 服务端照常返回 50 条，关键词任意替换立即生效。字段 1 的
 * `uin + 7 位后缀` 只影响推荐排序（换掉后结果集不变、顺序变），不影响能否查询。
 *
 * **不签名**：该命令没有登记在 `sign-policy.ts` 的 `SIGN_RULES` 里，`resolveSign`
 * 按未登记命令走 `needSign = false`；实测不签名能正常拿到回包。
 *
 * ## 回包
 *
 * 顶层 `6` = 本次结果集 id（每次不同），`7` = 回显请求里的字段 1（本实现不发，
 * 所以为空），`3` = 重复的图片条目。条目里：
 *
 *   - `1`/`2` 同一个 32 位 hex 资源 id；
 *   - `3`/`4` 原图宽高，`5` 原图 URL，`6` 原图字节数；
 *   - `7`~`11` 是缩略图一组的同构字段（`10` 缩略图 URL）；
 *   - `18` 语义未确认（观测到 573 / 18832 / 18926 / 19553 等值），不解。
 *
 * URL 形如 `https://wa.qq.com/qgif-web/<id>.<jpg|gif|png>?sign=<32hex>&t=<unix秒>`，
 * 签名与时间戳由服务端给，**不要自己拼**（`t` 是 CDN 缓存有效期，过期后重查）。
 */
import { decode, encode, message } from '../protobuf';
import { invokeTrpc, type TrpcSpec } from '../oidb/invoke';
import type { TrpcNative } from '../transport';

/** 条目里的无效/只读字段照样声明，`decode` 会跳过 wire 不匹配的未知字段。 */
const memeItemSchema = message([
  { name: 'id', tag: 1, type: 'string' },
  { name: 'id2', tag: 2, type: 'string' },
  { name: 'width', tag: 3, type: 'uint32' },
  { name: 'height', tag: 4, type: 'uint32' },
  { name: 'url', tag: 5, type: 'string' },
  { name: 'size', tag: 6, type: 'uint32' },
  { name: 'thumbId', tag: 7, type: 'string' },
  { name: 'thumbWidth', tag: 8, type: 'uint32' },
  { name: 'thumbHeight', tag: 9, type: 'uint32' },
  { name: 'thumbUrl', tag: 10, type: 'string' },
  { name: 'thumbSize', tag: 11, type: 'uint32' },
]);

const requestSchema = message([{ name: 'keyword', tag: 7, type: 'string' }]);

const responseSchema = message([
  { name: 'items', tag: 3, type: memeItemSchema, repeated: true },
  { name: 'requestId', tag: 6, type: 'string' },
  { name: 'echo', tag: 7, type: 'string' },
]);

/** 一条梗图推荐结果（只保留界面与发送要用的字段）。 */
export interface MemeSticker {
  /** 资源 id（32 位 hex），也是文件名主体。 */
  id: string;
  /** 原图宽高（像素）。 */
  width: number;
  height: number;
  /** 原图地址（带服务端签名）。 */
  url: string;
  /** 缩略图地址（带服务端签名）；服务端没给时回落到 `url`。 */
  thumbUrl: string;
  /** 缩略图宽高；服务端没给时回落到原图宽高。 */
  thumbWidth: number;
  thumbHeight: number;
  /** 原图字节数（0 = 服务端没给）。 */
  size: number;
}

export interface MemeSearchResult {
  items: MemeSticker[];
  /** 本次结果集 id（顶层字段 6），同一次查询回包内稳定。 */
  requestId: string;
}

interface RawItem {
  id?: string;
  width?: number;
  height?: number;
  url?: string;
  size?: number;
  thumbWidth?: number;
  thumbHeight?: number;
  thumbUrl?: string;
}

/** 只收带原图地址的条目 —— 空 URL 的条目发不出去，也没法展示。 */
function toSticker(raw: RawItem): MemeSticker | null {
  const id = raw.id?.trim() ?? '';
  const url = raw.url?.trim() ?? '';
  if (!id || !url) return null;
  const thumbUrl = raw.thumbUrl?.trim() || url;
  const width = raw.width ?? 0;
  const height = raw.height ?? 0;
  return {
    id,
    width,
    height,
    url,
    thumbUrl,
    thumbWidth: raw.thumbWidth || width,
    thumbHeight: raw.thumbHeight || height,
    size: raw.size ?? 0,
  };
}

/** trpc spec：`PicSearchSvr.PullPics`（raw SSO，不签名）。 */
export const SearchMeme: TrpcSpec<{ keyword: string }, MemeSearchResult> = {
  cmd: 'PicSearchSvr.PullPics',
  reqSchema: requestSchema,
  respSchema: responseSchema,
  serialize: ({ keyword }) => ({ keyword }),
  deserialize(body) {
    const items = (body.items as RawItem[] | undefined) ?? [];
    return {
      items: items.map(toSticker).filter((item): item is MemeSticker => item !== null),
      requestId: typeof body.requestId === 'string' ? body.requestId : '',
    };
  },
  /** 回包里 `18`/`20` 等未知字段不影响解析，但 schema 之外的字段会被跳过。 */
  decodeResponse(bytes) {
    return SearchMeme.deserialize(decode(responseSchema, bytes, { strict: false }));
  },
  encodeRequest: ({ keyword }) => encode(requestSchema, { keyword }),
};

/** 按关键词搜索梗图。`pid` 是当前在线 QQ 进程。 */
export function searchMeme(
  nt: TrpcNative,
  pid: number,
  keyword: string,
): Promise<MemeSearchResult> {
  return invokeTrpc(nt, pid, SearchMeme, { keyword });
}
