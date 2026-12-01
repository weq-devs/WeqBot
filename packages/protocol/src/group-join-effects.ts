import type { OpenedSession } from '@weqbot/wire';
import { invokeTrpc, type TrpcSpec } from './oidb/invoke';
import { ensureRetCodeZero } from './oidb/shared';
import { requireUin } from './oidb/write-validation';
import { message } from './protobuf';
import type { TrpcNative } from './transport';

export interface GroupJoinEffect {
  groupId: string;
  effectId: number;
  enabled: boolean;
  effectName: string;
}

interface GroupJoinEffectRow {
  setting?: { groupId?: bigint; effectId?: number; enabled?: boolean };
  effect?: { id?: number; name?: string };
}

const groupJoinEffectRow = message([
  {
    name: 'setting',
    tag: 1,
    type: message([
      { name: 'groupId', tag: 1, type: 'uint64' },
      { name: 'effectId', tag: 2, type: 'uint32' },
      { name: 'enabled', tag: 3, type: 'bool' },
    ]),
  },
  {
    name: 'effect',
    tag: 2,
    type: message([
      { name: 'id', tag: 1, type: 'uint32' },
      { name: 'name', tag: 2, type: 'string' },
    ]),
  },
]);

const queryGroupJoinEffects: TrpcSpec<string, GroupJoinEffect[]> = {
  cmd: 'Groupeffect.commop',
  reqSchema: message([
    { name: 'operation', tag: 1, type: 'uint32' },
    { name: 'uin', tag: 2, type: 'uint64' },
    { name: 'field3', tag: 3, type: 'uint32' },
    // tag 4 是手机版本。桌面请求省略。
    { name: 'field6', tag: 6, type: 'bytes', force: true },
  ]),
  respSchema: message([
    { name: 'result', tag: 1, type: 'int32' },
    {
      name: 'data',
      tag: 3,
      type: message([{ name: 'groups', tag: 4, type: groupJoinEffectRow, repeated: true }]),
    },
  ]),
  serialize: (uin) => ({
    operation: 2,
    uin: requireUin(uin),
    field3: 109,
    field6: new Uint8Array(),
  }),
  deserialize(body) {
    ensureRetCodeZero('查询入群特效', body.result, undefined);
    const data = body.data as { groups?: GroupJoinEffectRow[] } | undefined;
    if (!data) throw new Error('入群特效响应缺少查询结果');
    return (data.groups ?? []).map(({ setting, effect }) => {
      if (!setting?.groupId) throw new Error('入群特效响应缺少群号');
      return {
        groupId: String(setting.groupId),
        effectId: setting.effectId ?? effect?.id ?? 0,
        enabled: setting.enabled ?? false,
        effectName: effect?.name ?? '',
      };
    });
  },
};

/** 查询当前 SSO 会话账号在各群的入群特效。传入打开会话时返回的 sessionId 和 uin。 */
export function getGroupJoinEffects(
  nt: TrpcNative,
  session: Pick<OpenedSession, 'sessionId' | 'uin'>,
): Promise<GroupJoinEffect[]> {
  return invokeTrpc(nt, session.sessionId, queryGroupJoinEffects, session.uin);
}
