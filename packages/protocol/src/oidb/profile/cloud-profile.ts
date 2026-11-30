import { encode, decode, message } from '../../protobuf';
import { GetUserQqLevel } from './get-user-qq-level';
import { sendOidb, type PacketNative, type OidbNative, type TrpcNative } from '../../transport';
import { requireUin, responseObject } from '../write-validation';
import { invokeLegacyOidb } from '../legacy';

export const cloudProfileResponse = message([
  {
    name: 'body',
    tag: 1,
    type: message([
      { name: 'uid', tag: 1, type: 'string' },
      {
        name: 'properties',
        tag: 2,
        type: message([
          {
            name: 'numbers',
            tag: 1,
            repeated: true,
            type: message([
              { name: 'key', tag: 1, type: 'uint32' },
              { name: 'value', tag: 2, type: 'uint32', force: true },
            ]),
          },
          {
            name: 'bytes',
            tag: 2,
            repeated: true,
            type: message([
              { name: 'key', tag: 1, type: 'uint32' },
              { name: 'value', tag: 2, type: 'bytes', force: true },
            ]),
          },
        ]),
      },
      { name: 'uin', tag: 3, type: 'uint32' },
    ]),
  },
]);
export async function getCloudProfile(nt: OidbNative, pid: number, uin: string, keys: number[]) {
  const uidForm = /^u_[A-Za-z0-9_-]+$/.test(uin);
  const number = uidForm ? null : requireUin(uin);
  if (number !== null && number > 0xffffffffn) throw new Error('QQ 号超出支持范围');
  const body = responseObject(
    decode(
      cloudProfileResponse,
      await sendOidb(nt, pid, {
        command: 0xfe1,
        subCommand: 2,
        isUid: !uidForm,
        body: encode(uidForm ? cloudProfileUidRequest : GetUserQqLevel.reqSchema, {
          ...(uidForm ? { uid: uin } : { uin: Number(number) }),
          keys: keys.map((key) => ({ key })),
        }),
      }),
    ).body,
    '云端资料',
  );
  if (!uidForm && body.uin !== undefined && String(body.uin) !== uin)
    throw new Error('云端资料号码不匹配');
  if (uidForm && body.uid !== undefined && body.uid !== uin) throw new Error('云端资料 UID 不匹配');
  const props = responseObject(body.properties, '云端资料属性');
  const numbers = new Map<number, number>();
  const bytes = new Map<number, Uint8Array>();
  for (const raw of (props.numbers ?? []) as unknown[]) {
    const row = responseObject(raw, '数字属性');
    if (typeof row.key !== 'number' || typeof row.value !== 'number' || numbers.has(row.key))
      throw new Error('云端数字属性异常');
    numbers.set(row.key, row.value);
  }
  for (const raw of (props.bytes ?? []) as unknown[]) {
    const row = responseObject(raw, '字节属性');
    if (typeof row.key !== 'number' || !(row.value instanceof Uint8Array) || bytes.has(row.key))
      throw new Error('云端字节属性异常');
    bytes.set(row.key, row.value);
  }
  return {
    uid: typeof body.uid === 'string' ? body.uid : null,
    uin: typeof body.uin === 'number' && body.uin > 0 ? String(body.uin) : null,
    numbers,
    bytes,
  };
}

// UID 形式的 field 1 是 string，不能沿用 UIN 形式的 uint32 或信封标记。
const cloudProfileUidRequest = message([
  { name: 'uid', tag: 1, type: 'string' },
  {
    name: 'keys',
    tag: 3,
    repeated: true,
    type: message([{ name: 'key', tag: 1, type: 'uint32' }]),
  },
]);

export async function getCommonFriendCount(
  nt: PacketNative,
  pid: number,
  self: string,
  target: string,
) {
  const from = requireUin(self),
    to = requireUin(target);
  if (from > 0xffffffffn || to > 0xffffffffn || from === to)
    throw new Error('共同好友查询目标无效');
  const body = Buffer.alloc(10);
  body.writeUInt32BE(Number(from));
  body.writeUInt16BE(1, 4);
  body.writeUInt32BE(Number(to), 6);
  const reply = Buffer.from(await invokeLegacyOidb(nt, pid, 0x42d, 4, 'OidbSvc.0x42d_4', body, {}));
  if (reply.length < 8 || reply.readUInt32BE() !== Number(from))
    throw new Error('共同好友响应身份异常');
  const successes = reply.readUInt16BE(4);
  if (successes === 0 && reply.readUInt16BE(6) === 1) return null;
  if (
    successes !== 1 ||
    reply.length !== 14 ||
    reply.readUInt32BE(6) !== Number(to) ||
    reply.readUInt16BE(12) !== 0
  )
    throw new Error('共同好友响应目标或记录异常');
  const count = reply.readInt16BE(10);
  return count >= 0 ? count : null;
}
const commonGroup = message([
  { name: 'groupUin', tag: 1, type: 'uint64' },
  { name: 'groupCode', tag: 2, type: 'uint64' },
  { name: 'name', tag: 3, type: 'string' },
]);
const commonGroupsRequest = message([
  { name: 'from', tag: 1, type: 'uint64' },
  { name: 'to', tag: 2, type: 'uint64' },
  { name: 'qzoneDna', tag: 4, type: 'bool', force: true },
  { name: 'newDna', tag: 6, type: 'bool', force: true },
]);
export const commonGroupsResponse = message([
  { name: 'from', tag: 1, type: 'uint64' },
  { name: 'to', tag: 2, type: 'uint64' },
  {
    name: 'info',
    tag: 12,
    type: message([
      { name: 'groups', tag: 1, repeated: true, type: commonGroup },
      { name: 'recent', tag: 2, type: commonGroup },
    ]),
  },
]);
const commonAttributesResponse = message([
  ...commonGroupsResponse.fields,
  {
    name: 'attributes',
    tag: 14,
    repeated: true,
    type: message([
      { name: 'type', tag: 1, type: 'uint32' },
      { name: 'wording', tag: 3, type: 'string' },
    ]),
  },
]);

async function readCommonProfile(
  nt: TrpcNative,
  pid: number,
  self: string,
  target: string,
  clientVersion: string,
  schema: typeof commonGroupsResponse,
) {
  if (!clientVersion) throw new Error('未取得当前 QQ 版本，无法查询共同群');
  const from = requireUin(self),
    to = requireUin(target);
  if (from === to) throw new Error('不能查询与自己的共同群');
  const response = decode(
    schema,
    await invokeLegacyOidb(
      nt,
      pid,
      0xcf4,
      0,
      'OidbSvc.0xcf4',
      encode(commonGroupsRequest, { from, to, qzoneDna: true, newDna: false }),
      { clientVersion },
    ),
  );
  if (
    (response.from !== undefined && response.from !== from) ||
    (response.to !== undefined && response.to !== to)
  )
    throw new Error('共同群响应目标不匹配');
  return response;
}

function readCommonGroupList(value: unknown) {
  const info = responseObject(value, '共同群');
  const seen = new Set<string>();
  return ((info.groups ?? []) as unknown[]).map((raw) => {
    const row = responseObject(raw, '共同群记录');
    const groupCode = requireUin(String(row.groupCode)).toString();
    if (seen.has(groupCode)) throw new Error('共同群返回重复记录');
    seen.add(groupCode);
    return {
      groupCode,
      groupUin: row.groupUin === undefined ? null : requireUin(String(row.groupUin)).toString(),
      name: typeof row.name === 'string' ? row.name : '',
    };
  });
}

export async function getCommonGroups(
  nt: TrpcNative,
  pid: number,
  self: string,
  target: string,
  clientVersion: string,
) {
  const response = await readCommonProfile(
    nt,
    pid,
    self,
    target,
    clientVersion,
    commonGroupsResponse,
  );
  return readCommonGroupList(response.info);
}

export async function getCommonAttributes(
  nt: TrpcNative,
  pid: number,
  self: string,
  target: string,
  clientVersion: string,
) {
  const response = await readCommonProfile(
    nt,
    pid,
    self,
    target,
    clientVersion,
    commonAttributesResponse,
  );
  const attributes = response.attributes as Array<{ type?: number; wording?: string }> | undefined;
  let friendCount: number | null = null;
  if (response.from === BigInt(self) && response.to === BigInt(target)) {
    let present = false;
    const counts = new Set<number>();
    for (const { type, wording } of attributes ?? []) {
      if (type !== 7) continue;
      present = true;
      if (wording === undefined) continue;
      const count = /^我们有\s*(\d{1,10})\s*个共同好友[。！!]?$/.exec(wording.trim())?.[1];
      if (count !== undefined) counts.add(Number(count));
    }
    // QQ 对没有共同好友的联系人省略 type 7；有条目但无法识别时仍是未知。
    if (!present) friendCount = 0;
    else if (counts.size === 1) friendCount = counts.values().next().value ?? null;
  }
  try {
    return { friendCount, groups: readCommonGroupList(response.info) };
  } catch {
    return { friendCount, groups: null };
  }
}
