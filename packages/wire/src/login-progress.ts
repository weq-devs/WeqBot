/**
 * native 的 `QuickLoginEvent` → {@link LoginProgressEvent} 归一。
 *
 * 为什么放在 wire 而不是 bot：**形状是 native 的**。napi 把事件声明成
 * `{ kind, state?, message?, unusualDeviceCheckSig?, qrImage?, ... }`，其中
 * `unusualDeviceCheckSig` 是认证物料、`qrImage` 是几十 KB 的 PNG —— 进度
 * 事件只需要「现在到哪一步、该对用户说什么」。让三个调用方
 * （WebUI 登录页、WeQ 宿主、测试）各写一份 `kind` 解析，就是把 native 的
 * 形状漂移成本抄三遍。
 *
 * `qr-code` 会**按二进制放行**：图片是几十 KB 的 PNG，转 base64 会再涨三分之一，
 * 而这条事件在无头默认构建里根本没有消费者 —— 所以字节原样透传，由宿主决定
 * 要不要转（WebUI 在 `@weqbot/node` 里转成 base64 后推给页面）。
 *
 * 只认**已知**的 `kind`：不认识的一律返回 `undefined`（调用方忽略），
 * 不把它包装成 `info` 硬塞给用户 —— 多一条看不懂的提示比少一条更糟。
 */

import type { LoginProgressEvent } from './types';

/** 兜底文案：native 没给 `message` 时的阶段说明。 */
const STATE_MESSAGES: Record<string, string> = {
  'key-exchange': '正在与登录服务器协商会话密钥',
  'easy-login': '正在用本地 a1 换取登录票据',
  'unusual-device-wait':
    '当前设备被判定为异常设备，请在手机 QQ 上确认登录（手机上未登录该账号时请先扫码）',
  'easy-login-unusual': '已确认，正在换取登录票据',
};

/**
 * 异常设备：native 的 `unusual-device` 事件有时只带签名物料、不带 `message`。
 *
 * 这句话必须**一定**有值 —— 手机确认最长要等 45 秒（native 的 `FLOW_TIMEOUT`），
 * 期间页面没有别的反馈，一句话都没有就只剩一个转圈。
 */
const UNUSUAL_DEVICE_MESSAGE =
  '当前设备被判定为异常设备，请在手机 QQ 上确认登录；手机上未登录该账号时请先扫码登录，完成后会自动继续。';

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 取原始字节（PNG）。napi 给的是 `Buffer`（`Uint8Array` 子类）；这里用鸭子类型
 * 判，避免在纯 TS 包里依赖 Node 全局 `Buffer`。
 */
function binaryOf(value: unknown): Uint8Array | undefined {
  return value instanceof Uint8Array && value.byteLength > 0 ? value : undefined;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * 把 `qr-code` 的 PNG 字节编成 base64（不带 `data:` 前缀）。
 *
 * 用纯 TS 而非 `Buffer` / `btoa`：wire 是纯 TS 包（护栏脚本禁止 Node 全局以外
 * 的原生依赖，而 `btoa` 在 Node 里要 16+）。只在链路 `qrLogin`/WebUI 用到时
 * 才调，几十 KB 的输入一次编码可忽略。
 */
export function encodeQrImage(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64_ALPHABET[(n >> 18) & 63]! +
      BASE64_ALPHABET[(n >> 12) & 63]! +
      BASE64_ALPHABET[(n >> 6) & 63]! +
      BASE64_ALPHABET[n & 63]!;
  }
  if (i < bytes.length) {
    const rest = bytes.length - i;
    const n = (bytes[i]! << 16) | (rest === 2 ? bytes[i + 1]! << 8 : 0);
    out += BASE64_ALPHABET[(n >> 18) & 63]! + BASE64_ALPHABET[(n >> 12) & 63]!;
    out += rest === 2 ? `${BASE64_ALPHABET[(n >> 6) & 63]!}=` : '==';
  }
  return out;
}

/**
 * 把一条 native 事件归一成进度事件；不是进度事件（缺 `kind` / 未知 `kind`）
 * 时返回 `undefined`。
 *
 * `qr-code` 的两种来源：
 *
 * - 有 `qrUrl` / `qrImage`：异常设备确认时手机还没登录该账号，服务端要求先
 *   扫码登录 —— 这是**唯一**能拿到这张码的时机（快登路径不会另开扫码流程），
 *   所以按二进制原样放行，页面才有图可展示；
 * - 只有 `message`：图片缺失，仍把这句「先扫码登录」的提示转成 `info`。
 */
export function parseLoginProgress(event: unknown): LoginProgressEvent | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const record = event as Record<string, unknown>;
  const kind = textOf(record.kind);
  const state = textOf(record.state);
  const message = textOf(record.message);

  switch (kind) {
    case 'unusual-device':
      return {
        kind: 'unusual-device',
        ...(state ? { state } : {}),
        message: message || UNUSUAL_DEVICE_MESSAGE,
      };
    case 'state': {
      // 异常设备确认的信号只在这条流里出现一次，且它的阶段名就是
      // `unusual-device-wait`；保持 `state` 语义不变，文案照 native 的来。
      const text = message || STATE_MESSAGES[state];
      if (!text) return undefined;
      return { kind: 'state', ...(state ? { state } : {}), message: text };
    }
    case 'qr-state': {
      if (!state) return undefined;
      return { kind: 'qr-state', state, message: message || state };
    }
    case 'qr-code': {
      const qrUrl = textOf(record.qrUrl);
      const qrImage = binaryOf(record.qrImage);
      if (!qrUrl && !qrImage) {
        // 服务端这次没给可用二维码：只剩「先扫码登录」的说明。
        return message ? { kind: 'info', message } : undefined;
      }
      return {
        kind: 'qr-code',
        // 图已经在手上，文案只是可选说明；缺省时给一句兜底，`message` 在契约里
        // 是必填（页面拿它当进度条文案）。
        message: message || '手机 QQ 还没有登录该账号：扫码登录后会自动继续确认',
        ...(qrUrl ? { qrUrl } : {}),
        ...(qrImage ? { qrImage } : {}),
      };
    }
    case 'info': {
      if (!message) return undefined;
      return { kind: 'info', message };
    }
    default:
      return undefined;
  }
}

/** 这条进度是否意味着「手机确认中」（页面要拉长等待提示、不能当作卡死）。 */
export function isAwaitingPhoneConfirmation(event: LoginProgressEvent): boolean {
  // 异常设备期间下发的二维码同样属于「等用户去动手机」：手机还没登录该账号，
  // 得先扫码登录才能继续。
  if (event.kind === 'unusual-device' || event.kind === 'qr-code') return true;
  if (event.kind === 'state') {
    return event.state === 'unusual-device-wait' || event.state === 'easy-login-unusual';
  }
  return event.kind === 'qr-state' && event.state === 'waiting-confirm';
}
