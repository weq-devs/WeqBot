/**
 * `parseLoginProgress`：native 的 `QuickLoginEvent` → 面向用户的进度事件。
 *
 * 守两条线：
 *
 * 1. **异常设备一定有话可说** —— native 等手机确认最长 45 秒，message 缺失时
 *    必须由这一层补上，否则页面只剩一个转圈。
 * 2. **签名物料不外流** —— `unusualDeviceCheckSig` / `uinToken` 不能出现在
 *    返回值里；上层没有用处，多传一次就多一个泄漏面。
 *    唯一的例外是 `qr-code` 的图片：异常设备确认时手机可能还没登录该账号，
 *    这张码是用户继续下去的唯一入口，必须原样透传（宿主再决定怎么编码）。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeQrImage,
  isAwaitingPhoneConfirmation,
  parseLoginProgress,
} from '../src/login-progress';

test('unusual-device 带 native 文案原样透出', () => {
  const progress = parseLoginProgress({
    kind: 'unusual-device',
    state: 'unusual-device',
    message: '当前设备被判定为异常设备，需要用户确认或扫码',
    unusualDeviceCheckSig: Buffer.from([1, 2, 3]),
  });
  assert.equal(progress?.kind, 'unusual-device');
  assert.equal(progress?.message, '当前设备被判定为异常设备，需要用户确认或扫码');
  assert.equal(isAwaitingPhoneConfirmation(progress!), true);
});

test('unusual-device 缺 message 时补上手机确认提示（不能返回空文案）', () => {
  const progress = parseLoginProgress({ kind: 'unusual-device', unusualDeviceQrSig: 'abc' });
  assert.equal(progress?.kind, 'unusual-device');
  assert.match(progress!.message, /确认登录/);
});

test('unusual-device-wait 阶段没有 message 时用阶段名兜底', () => {
  const progress = parseLoginProgress({ kind: 'state', state: 'unusual-device-wait' });
  assert.equal(progress?.kind, 'state');
  assert.equal(progress?.state, 'unusual-device-wait');
  assert.match(progress!.message, /确认登录/);
  assert.equal(isAwaitingPhoneConfirmation(progress!), true);
});

test('认证物料不出现在返回值里', () => {
  const progress = parseLoginProgress({
    kind: 'unusual-device',
    unusualDeviceCheckSig: Buffer.alloc(32),
    unusualDeviceQrSig: 'sig',
    uinToken: 'token',
  });
  assert.ok(progress);
  const keys = Object.keys(progress).sort();
  assert.deepEqual(keys, ['kind', 'message']);
});

test('已知阶段按阶段名映射成中文说明', () => {
  const progress = parseLoginProgress({ kind: 'state', state: 'key-exchange' });
  assert.equal(progress?.kind, 'state');
  assert.match(progress!.message, /会话密钥/);
});

test('qr-code 带图片时透出 url / PNG 原始字节与文案', () => {
  const image = Buffer.alloc(64, 7);
  const progress = parseLoginProgress({
    kind: 'qr-code',
    qrUrl: 'https://x',
    qrImage: image,
    message: '手机 QQ 已登录该账号时点击“确认登录”；未登录时请先扫码登录',
  });
  assert.equal(progress?.kind, 'qr-code');
  assert.equal(progress?.qrUrl, 'https://x');
  assert.equal(progress?.qrImage?.byteLength, 64);
  assert.match(progress!.message, /扫码登录/);
  assert.equal(isAwaitingPhoneConfirmation(progress!), true);
});

test('qr-code 只有图片、没有 url 时也能展示', () => {
  const progress = parseLoginProgress({ kind: 'qr-code', qrImage: Buffer.alloc(8, 1) });
  assert.equal(progress?.kind, 'qr-code');
  assert.ok(progress?.qrImage);
  assert.equal(progress?.qrUrl, undefined);
});

test('encodeQrImage 与 Buffer 的 base64 一致（含三种收尾对齐）', () => {
  for (const length of [0, 1, 2, 3, 4, 5, 6, 17]) {
    const bytes = Buffer.alloc(length, 0x5a);
    assert.equal(encodeQrImage(bytes), bytes.toString('base64'), `len=${length}`);
  }
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(encodeQrImage(png), png.toString('base64'));
});

test('qr-code 没有图时退化成 info，只留「先扫码登录」的说明', () => {
  const progress = parseLoginProgress({ kind: 'qr-code', message: '未登录时请先扫码登录' });
  assert.equal(progress?.kind, 'info');
  assert.deepEqual(Object.keys(progress!).sort(), ['kind', 'message']);
});

test('未知 kind / 缺 kind / 非对象一律忽略（不硬塞一条看不懂的提示）', () => {
  assert.equal(parseLoginProgress({ kind: 'qr-code' }), undefined);
  assert.equal(parseLoginProgress({ kind: 'whatever' }), undefined);
  assert.equal(parseLoginProgress({ state: 'key-exchange' }), undefined);
  assert.equal(parseLoginProgress(null), undefined);
  assert.equal(parseLoginProgress('unusual-device'), undefined);
});

test('qr-state 透出状态与文案；confirmed 不算等待确认', () => {
  const progress = parseLoginProgress({
    kind: 'qr-state',
    state: 'waiting-confirm',
    message: '已扫码，等待手机确认',
  });
  assert.equal(progress?.kind, 'qr-state');
  assert.equal(progress?.state, 'waiting-confirm');
  assert.equal(isAwaitingPhoneConfirmation(progress!), true);

  const confirmed = parseLoginProgress({ kind: 'qr-state', state: 'confirmed' });
  assert.equal(confirmed?.state, 'confirmed');
  assert.equal(isAwaitingPhoneConfirmation(confirmed!), false);
});
