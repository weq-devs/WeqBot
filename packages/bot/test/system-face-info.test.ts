/**
 * 0x9154_1 / 0x9155_1 条目 → `SystemFaceInfo` 的映射。
 *
 * 重点是 Unicode 表情组：`qSid` 是字形（`😊`）而非十进制串，旧实现
 * `Number(qSid) || 0` 会把它们全部塌成 `faceId: 0`。现在用 `qCid` 码点兜底，
 * 并且**不**再为映射不出 id 的条目伪造 `faceId: 0`。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { SysFaceEntry } from '@weqbot/protocol';
import { numericFaceId, systemFaceInfo } from '../src/system-face-info';

function entry(overrides: Partial<SysFaceEntry> = {}): SysFaceEntry {
  return {
    qSid: '14',
    qDes: '/微笑',
    emCode: '',
    qCid: 0,
    aniStickerType: null,
    aniStickerPackId: null,
    aniStickerId: null,
    url: null,
    advUrl: null,
    emojiNameAlias: [],
    aniStickerWidth: null,
    aniStickerHeight: null,
    ...overrides,
  };
}

test('普通小黄脸：qSid 即 faceId，q_sid 原样保留', () => {
  const info = systemFaceInfo(entry({ qSid: '14', qDes: '/微笑', qCid: 14 }));
  assert.deepEqual(info, {
    faceId: 14,
    name: '/微笑',
    isSuper: false,
    qSid: '14',
  });
});

test('Unicode 字符表情：回退到 qCid 码点，不再塌成 faceId 0', () => {
  const info = systemFaceInfo(entry({ qSid: '😊', qDes: '/嘿嘿', qCid: 128522, emCode: '400832' }));
  assert.deepEqual(info, {
    faceId: 128522,
    name: '/嘿嘿',
    isSuper: false,
    qSid: '😊',
    unicode: true,
    emojiId: '400832',
  });
});

test('多个 Unicode 表情各自得到不同 faceId', () => {
  const ids = ['😊', '😌', '👍'].map((glyph) => {
    const info = systemFaceInfo(
      entry({ qSid: glyph, qDes: glyph, qCid: glyph.codePointAt(0) ?? 0 }),
    );
    return info?.faceId;
  });
  assert.deepEqual(ids, [0x1f60a, 0x1f60c, 0x1f44d]);
});

test('aniStickerType 只有 > 0 才算超级表情', () => {
  assert.equal(systemFaceInfo(entry({ aniStickerType: 3 }))?.isSuper, true);
  assert.equal(systemFaceInfo(entry({ aniStickerType: 0 }))?.isSuper, false);
  assert.equal(systemFaceInfo(entry({ aniStickerType: null }))?.isSuper, false);
});

test('拿不到数字 id 的条目返回 null，不伪造 faceId 0', () => {
  assert.equal(systemFaceInfo(entry({ qSid: '😊', qCid: null })), null);
  assert.equal(systemFaceInfo(entry({ qSid: '😊', qCid: 0 })), null);
  assert.equal(systemFaceInfo(entry({ qSid: '' })), null);
  // 超出安全整数范围的「数字」同样不可用。
  assert.equal(systemFaceInfo(entry({ qSid: '99999999999999999999' })), null);
});

test('numericFaceId 优先用 qSid，非十进制时回退 qCid', () => {
  assert.equal(numericFaceId({ qSid: '392', qCid: 1 }), 392);
  assert.equal(numericFaceId({ qSid: '😊', qCid: 128522 }), 128522);
  assert.equal(numericFaceId({ qSid: '0', qCid: null }), null);
});
