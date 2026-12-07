// 0xFE1_3 — fetch a user's QQ 秀 (QQ Show) URL.
//
// 同 GetUserQqLevel (0xFE1_2) 的属性结构。47233 返回形象 URL，47237 返回展示状态。
//
// `uinForm` is set (envelope reserved=1) so the server takes the UIN-form
// validation path, same as 0xFE1_2.

import { message } from '../../protobuf';
import { toInt } from '../shared';
import { invokeOidb, type OidbSpec } from '../invoke';
import type { OidbNative } from '../../transport';

const QQ_SHOW_KEY = 47233;
const QQ_SHOW_DISPLAY_KEY = 47237;

const QQ_SHOW_KEY_FIELD = message([{ name: 'key', tag: 1, type: 'uint32' }]);

const QQ_SHOW_REQ = message([
  { name: 'uin', tag: 1, type: 'uint32' },
  { name: 'keys', tag: 3, type: QQ_SHOW_KEY_FIELD, repeated: true },
  { name: 'version', tag: 5, type: 'string', force: true },
]);

const QQ_SHOW_DISPLAY_ENTRY = message([
  { name: 'key', tag: 1, type: 'uint32' },
  { name: 'value', tag: 2, type: 'uint32', force: true },
]);

const QQ_SHOW_ENTRY = message([
  { name: 'key', tag: 1, type: 'uint32' },
  { name: 'url', tag: 2, type: 'string' },
]);

const QQ_SHOW_DATA = message([
  { name: 'display', tag: 1, type: QQ_SHOW_DISPLAY_ENTRY },
  { name: 'entry', tag: 2, type: QQ_SHOW_ENTRY },
]);

const QQ_SHOW_PROFILE = message([
  { name: 'uin', tag: 1, type: 'uint32' },
  { name: 'show', tag: 2, type: QQ_SHOW_DATA },
]);

const QQ_SHOW_RESP = message([{ name: 'profile', tag: 1, type: QQ_SHOW_PROFILE }]);

export interface QqShowInfo {
  uin: number;
  /** 是否有 QQ 秀;未命中时 false。 */
  hasShow: boolean;
  /** QQ 秀图片 URL,未命中时为空字符串。 */
  url: string;
  /** 47237 的原始数值，未返回时为 null。 */
  displayStatus: number | null;
}

export namespace GetQqShowUrl {
  export const command = 0xfe1;
  export const subCommand = 3;
  // 0xfe1_3 不在 LagrangeV2 签名白名单里（白名单只有 0xfe1_2 / 0xfe1_8），needSign = false。
  export const uinForm = true;
  export const reqSchema = QQ_SHOW_REQ;
  export const respSchema = QQ_SHOW_RESP;

  export interface Params {
    uin: number;
  }

  export const serialize = (p: Params): Record<string, unknown> => ({
    uin: p.uin,
    keys: [{ key: QQ_SHOW_KEY }, { key: QQ_SHOW_DISPLAY_KEY }],
    version: '',
  });

  export const deserialize = (body: Record<string, unknown>): QqShowInfo => {
    const profile = body.profile as Record<string, unknown> | undefined;
    if (!profile) throw new Error('qq show response body missing');

    const show = profile.show as Record<string, Record<string, unknown>> | undefined;
    const entry = show?.entry;
    const display = show?.display;
    const url = toInt(entry?.key) === QQ_SHOW_KEY ? ((entry?.url as string | undefined) ?? '') : '';
    const displayStatus =
      display?.key === QQ_SHOW_DISPLAY_KEY && typeof display.value === 'number'
        ? display.value
        : null;
    return { uin: toInt(profile.uin), hasShow: url !== '', url, displayStatus };
  };

  export const invoke = (nt: OidbNative, pid: number, params: Params): Promise<QqShowInfo> =>
    invokeOidb(nt, pid, GetQqShowUrl as OidbSpec<Params, QqShowInfo>, params);
}
