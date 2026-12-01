import { randomInt } from 'node:crypto';
import { computeSha1StateV } from '../highway/sha1-stream';
import { WebRequestError } from '../web/http';
import {
  GuildRpcError,
  type GuildWebCredential,
  guildPageTarget,
  requestGuildWebPost,
} from './http';
import { isRecord } from './records';

const PROXY_PATH = '/proxy/domain/richmedia.qq.com';
const HASH_BLOCK_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 30 * HASH_BLOCK_BYTES;
const MAX_PARALLEL_SLICES = 5;
const IMAGE_UPLOAD = { appid: 1002, agent_type: 34, business_type: 1 };

export interface GuildUploadedImage {
  taskId: string;
  url: string;
  width: number;
  height: number;
}

function uploadResponse(value: unknown, method: string): Record<string, unknown> {
  if (!isRecord(value)) throw new WebRequestError('decode', `QQ 频道 ${method} 响应格式无效`);
  const code = value.retcode ?? value.code;
  if (code === 0 || (method === 'ApplySliceUpload' && code === undefined)) return value;
  if (typeof code === 'number') {
    throw new GuildRpcError(
      method,
      code,
      undefined,
      typeof value.message === 'string' ? value.message : '',
    );
  }
  throw new WebRequestError('decode', `QQ 频道 ${method} 缺少有效的响应状态`);
}

function completedImage(response: Record<string, unknown>): GuildUploadedImage | undefined {
  const bitmap = response.slice_bitmap;
  if (typeof bitmap !== 'string' || bitmap === '') return undefined;
  try {
    if (!/^\xff+$/.test(atob(bitmap))) return undefined;
  } catch {
    throw new WebRequestError('decode', 'QQ 频道图片上传响应的 slice_bitmap 无效');
  }

  try {
    if (typeof response.extend_info !== 'string') throw new TypeError();
    const metadata: unknown = JSON.parse(
      Buffer.from(atob(response.extend_info), 'latin1').toString('utf8'),
    );
    const image =
      isRecord(metadata) && Array.isArray(metadata.img_infos) ? metadata.img_infos[1] : undefined;
    if (!isRecord(image)) throw new TypeError();
    const { img_url: url, img_width: width, img_height: height } = image;
    if (
      typeof url !== 'string' ||
      !URL.canParse(url) ||
      new URL(url).protocol !== 'https:' ||
      typeof width !== 'number' ||
      !Number.isSafeInteger(width) ||
      width <= 0 ||
      typeof height !== 'number' ||
      !Number.isSafeInteger(height) ||
      height <= 0
    ) {
      throw new TypeError();
    }
    return { taskId: String(1_000_000_000_000_000 + randomInt(2 ** 48 - 1)), url, width, height };
  } catch {
    throw new WebRequestError('decode', 'QQ 频道图片上传完成后缺少有效的 extend_info 图片数据');
  }
}

/** 上传帖子和评论共用的图片，返回可直接提交的图片引用。 */
export async function uploadGuildImage(
  credential: GuildWebCredential,
  guild: string,
  image: Uint8Array,
  signal?: AbortSignal,
): Promise<GuildUploadedImage> {
  const { referer } = guildPageTarget(guild);
  signal?.throwIfAborted();
  if (image.byteLength === 0 || image.byteLength > MAX_IMAGE_BYTES) {
    throw new RangeError('QQ 频道图片大小必须大于 0 且不超过 30 MiB');
  }
  // 固定上传内容，避免调用方在计算哈希后修改原始缓冲区。
  const bytes = Buffer.from(image);
  const size = bytes.length;
  // 网页固定每 1 MiB 记录一次 SHA-1 中间状态，上传的分片大小由服务端另行指定。
  const hashes = computeSha1StateV(bytes, Math.ceil(size / HASH_BLOCK_BYTES), HASH_BLOCK_BYTES).map(
    (hash) => Buffer.from(hash).toString('hex'),
  );
  const applyMethod = 'ApplySliceUpload';
  const apply = uploadResponse(
    await requestGuildWebPost(credential, `${PROXY_PATH}/${applyMethod}`, {
      referer,
      bareUin: true,
      signal,
      headers: { 'Content-Type': 'application/json', Accept: '*/*' },
      body: JSON.stringify({
        ...IMAGE_UPLOAD,
        size,
        is_origin: true,
        is_try_full_upload: false,
        sha1: hashes.at(-1),
      }),
    }),
    applyMethod,
  );
  const cached = completedImage(apply);
  if (cached) return cached;
  const ukey = apply.ukey;
  const sliceSize = isRecord(apply.slice_strategy) ? apply.slice_strategy.slice_size : undefined;
  if (
    typeof ukey !== 'string' ||
    ukey.length < 12 ||
    /[^\x21-\x7e]/.test(ukey) ||
    typeof sliceSize !== 'number' ||
    !Number.isSafeInteger(sliceSize) ||
    sliceSize <= 0
  ) {
    throw new WebRequestError('decode', 'QQ 频道图片上传申请缺少有效的上传凭据或分片策略');
  }

  const sliceCount = Math.ceil(size / sliceSize);
  const upload = 'UploadSliceData';
  const controller = new AbortController();
  const uploadSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const sendSlice = async (index: number): Promise<Record<string, unknown>> => {
    const start = index * sliceSize;
    const next = start + sliceSize;
    return uploadResponse(
      await requestGuildWebPost(credential, `${PROXY_PATH}/${upload}`, {
        params: { ukey: ukey.slice(0, 12), index: String(index) },
        referer,
        bareUin: true,
        signal: uploadSignal,
        timeoutMs: 120_000,
        headers: {
          Accept: '*/*',
          'Content-Type': 'application/octet-stream',
          appid: String(IMAGE_UPLOAD.appid),
          agent_type: String(IMAGE_UPLOAD.agent_type),
          business_type: String(IMAGE_UPLOAD.business_type),
          'x-richmedia-ukey': ukey,
          'x-richmedia-range-start': String(start),
          'x-richmedia-range-end': String(Math.min(size, next - 1)),
          ...(index === 0 ? { 'x-richmedia-cumulatesha1': JSON.stringify(hashes) } : {}),
          ...(index > 0 && index === sliceCount - 1 ? { 'x-richmedia-is-last-slice': '1' } : {}),
        },
        body: bytes.subarray(start, next),
      }),
      upload,
    );
  };

  let completed = completedImage(await sendSlice(0));
  if (completed) return completed;
  if (sliceCount > 1) {
    let nextIndex = 1;
    const sendMiddleSlices = async () => {
      while (nextIndex < sliceCount - 1) {
        try {
          await sendSlice(nextIndex++);
        } catch (error) {
          controller.abort(error);
          throw error;
        }
      }
    };
    const middle = await Promise.allSettled(
      Array.from({ length: Math.min(MAX_PARALLEL_SLICES, sliceCount - 2) }, sendMiddleSlices),
    );
    const failure = middle.find((result) => result.status === 'rejected');
    if (failure) throw controller.signal.reason;
    completed = completedImage(await sendSlice(sliceCount - 1));
  }
  if (!completed) throw new WebRequestError('decode', 'QQ 频道图片上传未返回完成状态');
  return completed;
}
