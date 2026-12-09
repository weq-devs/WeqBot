/** 查询指定 UIN 正在使用的个性装扮。 */

import { message } from '../../protobuf';
import type { TrpcNative } from '../../transport';
import { invokeTrpc, type TrpcSpec } from '../invoke';

export const GET_USER_DRESS_USING_CMD =
  'trpc.qqva.qc_userinfo_server.QcUserinfoServer.SsoGetUserOrFriendUsing';

// 抓包值。省略后字体会退回「默认字体」，即使目标实际使用了其它字体。
export const USER_DRESS_FONT_ID = 10014;

const CLIENT = message([{ name: 'platform', tag: 1, type: 'uint32' }]);

const REQUEST = message([
  { name: 'client', tag: 1, type: CLIENT },
  { name: 'scope', tag: 2, type: 'uint32' },
  { name: 'targetUin', tag: 3, type: 'uint32' },
  { name: 'fontId', tag: 5, type: 'uint32' },
]);

const ITEM = message([
  { name: 'appId', tag: 1, type: 'uint32' },
  { name: 'itemId', tag: 2, type: 'uint32' },
  { name: 'name', tag: 3, type: 'string' },
  { name: 'key', tag: 5, type: 'string' },
  { name: 'previewUrl', tag: 6, type: 'string' },
]);

const RESPONSE = message([{ name: 'items', tag: 1, type: ITEM, repeated: true }]);

export interface UserDressUsingItem {
  appId: number;
  itemId: number;
  name: string;
  key: string;
  previewUrl: string;
}

export interface UserDressUsingResult {
  targetUin: number;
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
    return { client: { platform: 2 }, scope: 1, targetUin, fontId: USER_DRESS_FONT_ID };
  }

  export function deserialize(body: Record<string, unknown>): UserDressUsingItem[] {
    const rawItems = body.items as Record<string, unknown>[] | undefined;
    if (!rawItems?.length) throw new Error('查询用户个性装扮未返回数据');
    return rawItems.map((item) => ({
      appId: Number(item.appId ?? 0),
      itemId: Number(item.itemId ?? 0),
      name: String(item.name ?? ''),
      key: String(item.key ?? ''),
      previewUrl: String(item.previewUrl ?? ''),
    }));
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
