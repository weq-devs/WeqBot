/**
 * 0x9154_1 / 0x9155_1 的目录条目 → OneBot 后端的 `SystemFaceInfo`。
 *
 * `qSid` 不一定能转数字：普通小黄脸是十进制串（`14`），而 Unicode 字符表情组
 * 直接返回字形（`😊`）。以前 `Number(qSid) || 0` 会把整组 Unicode 表情全塌成
 * `faceId: 0`，拍平后无法区分也无法反查。这里用 `qCid` 兜底 —— 服务端对这类
 * 条目把 Unicode 码点放在 `qCid`（`😊` → 128522），与 WeQ 自己 `emoji.db` 的
 * `81214 unicodeId` 语义一致。
 *
 * 两者都拿不到正整数的条目返回 `null`，由调用方记录并跳过：映射不出数字
 * faceId 就无法参与 OneBot 的 `face_id` 接口，静默塞 0 只会制造假条目。
 */

import type { SysFaceEntry } from '@weqbot/protocol';
import type { SystemFaceInfo } from '@weqbot/onebot';

/** 十进制串且是安全正整数。 */
function decimalFaceId(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** 目录条目的数字 faceId：优先 `qSid`，Unicode 组回退到 `qCid` 码点。 */
export function numericFaceId(entry: Pick<SysFaceEntry, 'qSid' | 'qCid'>): number | null {
  const fromSid = decimalFaceId(entry.qSid);
  if (fromSid !== null) return fromSid;
  if (entry.qCid !== null && Number.isSafeInteger(entry.qCid) && entry.qCid > 0) {
    return entry.qCid;
  }
  return null;
}

/** 拍平后的目录条目；`qSid` 保留，Unicode 组额外标记 `unicode`。 */
export function systemFaceInfo(entry: SysFaceEntry): SystemFaceInfo | null {
  const faceId = numericFaceId(entry);
  if (faceId === null) return null;

  const numericSid = decimalFaceId(entry.qSid) !== null;
  return {
    faceId,
    name: entry.qDes || entry.qSid,
    // `aniStickerType > 0` 才是动态 / 超级表情；0 只是显式声明「没有动画」。
    isSuper: entry.aniStickerType !== null && entry.aniStickerType > 0,
    qSid: entry.qSid,
    ...(numericSid ? {} : { unicode: true }),
    ...(entry.emCode ? { emojiId: entry.emCode } : {}),
  };
}
