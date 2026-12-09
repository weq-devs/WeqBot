/**
 * 查询指定 UIN 正在使用的个性装扮。
 *
 * **只返回真实装扮**：名片(15)、浮屏(22)、来电(17)、戳一戳(47) 等服务端会解析的类别。
 * 气泡(2)、字体(5)、头像(23) 服务端不解析，恒回默认款（itemId 0）；即使请求里塞一个
 * 字体 id，回包也只是照抄 id 再去反查名字/预览图，与目标账号实际用什么无关。所以这几类
 * 在这里直接剔除，见 {@link UNRESOLVABLE_APPS}。
 */

import { message } from '../../protobuf';
import type { TrpcNative } from '../../transport';
import { invokeTrpc, type TrpcSpec } from '../invoke';

export const GET_USER_DRESS_USING_CMD =
  'trpc.qqva.qc_userinfo_server.QcUserinfoServer.SsoGetUserOrFriendUsing';

const CLIENT = message([{ name: 'platform', tag: 1, type: 'uint32' }]);

const REQUEST = message([
  { name: 'client', tag: 1, type: CLIENT },
  { name: 'scope', tag: 2, type: 'uint32' },
  { name: 'targetUin', tag: 3, type: 'uint32' },
]);

const ITEM = message([
  { name: 'appId', tag: 1, type: 'uint32' },
  { name: 'itemId', tag: 2, type: 'uint32' },
  { name: 'name', tag: 3, type: 'string' },
  { name: 'key', tag: 5, type: 'string' },
  { name: 'previewUrl', tag: 6, type: 'string' },
]);

const RESPONSE = message([{ name: 'items', tag: 1, type: ITEM, repeated: true }]);

/**
 * 服务端对他人永远回默认款的类别：气泡(2) / 字体(5) / 头像(23)。
 *
 * 与好友装扮 SSR 页（{@link ../../web/friend-dress} 的 `UNRESOLVABLE_APPS`）保持同一
 * 口径 —— 两边都是「按 targetUin 查拿不到真值」，区别只是这类查询更快。剔除后上层
 * 不必再各自判断一次「itemId 为 0 是不是没设」。
 */
const UNRESOLVABLE_APPS = new Set([2, 5, 23]);

export interface UserDressUsingItem {
  appId: number;
  itemId: number;
  name: string;
  key: string;
  previewUrl: string;
}

export interface UserDressUsingResult {
  targetUin: number;
  /** 已剔除气泡/字体/头像；可能为空数组（对方没设任何可解析的装扮）。 */
  items: UserDressUsingItem[];
}

export namespace GetUserDressUsing {
  export const cmd = GET_USER_DRESS_USING_CMD;
  export const reqSchema = REQUEST;
  export const respSchema = RESPONSE;

  export interface Params {
    targetUin: number;
  }

  export function serialize({ targetUin }: Params): Record<string, unknown> {
    if (!Number.isInteger(targetUin) || targetUin < 1 || targetUin > 0xffffffff) {
      throw new Error(`无效的目标 UIN: ${targetUin}`);
    }
    return { client: { platform: 2 }, scope: 1, targetUin };
  }

  export function deserialize(body: Record<string, unknown>): UserDressUsingItem[] {
    const rawItems = body.items as Record<string, unknown>[] | undefined;
    if (!rawItems?.length) throw new Error('查询用户个性装扮未返回数据');
    return rawItems
      .map((item) => ({
        appId: Number(item.appId ?? 0),
        itemId: Number(item.itemId ?? 0),
        name: String(item.name ?? ''),
        key: String(item.key ?? ''),
        previewUrl: String(item.previewUrl ?? ''),
      }))
      .filter((item) => !UNRESOLVABLE_APPS.has(item.appId));
  }

  export const invoke = (
    nt: TrpcNative,
    pid: number,
    params: Params,
  ): Promise<UserDressUsingResult> =>
    invokeTrpc(nt, pid, GetUserDressUsing as TrpcSpec<Params, UserDressUsingItem[]>, params).then(
      (items) => ({ targetUin: params.targetUin, items }),
    );
}
