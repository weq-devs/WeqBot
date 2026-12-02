import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encode, message, type ProtoMessage } from '../src/protobuf';
import { decodeGuildMessage, getGuildMessages } from '../src/guild/messages';

const credential = { uin: '10001', pskey: 'fixture' };

/**
 * 夹具只保留解码需要的最小字段，tag 与 `src/guild/messages.ts` 的私有
 * schema 一致；用它 encode 出和真实响应同构的 base64 消息。
 */
const textElem: ProtoMessage = message([{ name: 'str', tag: 1, type: 'bytes' }]);
const faceElem: ProtoMessage = message([{ name: 'index', tag: 1, type: 'uint32' }]);
const notOnlineImage: ProtoMessage = message([
  { name: 'filePath', tag: 1, type: 'bytes' },
  { name: 'picHeight', tag: 8, type: 'uint32' },
  { name: 'picWidth', tag: 9, type: 'uint32' },
]);
const commonElem: ProtoMessage = message([
  { name: 'serviceType', tag: 1, type: 'uint32' },
  { name: 'pbElem', tag: 2, type: 'bytes' },
]);
const elem: ProtoMessage = message([
  { name: 'text', tag: 1, type: textElem },
  { name: 'face', tag: 2, type: faceElem },
  { name: 'notOnlineImage', tag: 4, type: notOnlineImage },
  { name: 'commonElem', tag: 53, type: commonElem },
]);
const richText: ProtoMessage = message([{ name: 'elems', tag: 2, type: elem, repeated: true }]);
const body: ProtoMessage = message([{ name: 'richText', tag: 1, type: richText }]);
const routingHead: ProtoMessage = message([
  { name: 'guildId', tag: 1, type: 'uint64' },
  { name: 'channelId', tag: 2, type: 'uint64' },
  { name: 'fromTinyId', tag: 4, type: 'uint64' },
]);
const contentHead: ProtoMessage = message([
  { name: 'msgType', tag: 1, type: 'uint64' },
  { name: 'msgSeq', tag: 4, type: 'uint64' },
  { name: 'msgTime', tag: 6, type: 'uint64' },
]);
const head: ProtoMessage = message([
  { name: 'routingHead', tag: 1, type: routingHead },
  { name: 'contentHead', tag: 2, type: contentHead },
]);
const extInfo: ProtoMessage = message([
  { name: 'fromNick', tag: 1, type: 'bytes' },
  { name: 'visibility', tag: 4, type: 'uint32' },
  { name: 'memberName', tag: 8, type: 'bytes' },
  { name: 'fromAvatar', tag: 15, type: 'bytes' },
]);
const guildMsg: ProtoMessage = message([
  { name: 'head', tag: 1, type: head },
  { name: 'body', tag: 3, type: body },
  { name: 'extInfo', tag: 4, type: extInfo },
]);

const markdownPb: ProtoMessage = message([{ name: 'content', tag: 1, type: 'string' }]);

function base64Message(options: {
  seq: number;
  time?: number;
  text?: string;
  faceId?: number;
  imagePath?: string;
  markdown?: string;
  serviceType?: number;
  visibility?: number;
  msgType?: number;
  avatarMeta?: string;
}): string {
  const elems: Record<string, unknown>[] = [];
  if (options.text !== undefined) elems.push({ text: { str: Buffer.from(options.text) } });
  if (options.faceId !== undefined) elems.push({ face: { index: options.faceId } });
  if (options.imagePath !== undefined)
    elems.push({
      notOnlineImage: {
        filePath: Buffer.from(options.imagePath),
        picWidth: 640,
        picHeight: 360,
      },
    });
  if (options.markdown !== undefined)
    elems.push({
      commonElem: {
        serviceType: options.serviceType ?? 45,
        pbElem: encode(markdownPb, { content: options.markdown }),
      },
    });
  const bytes = encode(guildMsg, {
    head: {
      routingHead: { guildId: 123n, channelId: 456n, fromTinyId: 789n },
      contentHead: {
        msgType: BigInt(options.msgType ?? 3840),
        msgSeq: BigInt(options.seq),
        msgTime: BigInt(options.time ?? 1_700_000_000),
      },
    },
    body: { richText: { elems } },
    extInfo: {
      fromNick: Buffer.from('测试昵称'),
      memberName: Buffer.from('测试昵称'),
      visibility: options.visibility ?? 0,
      fromAvatar: Buffer.from(options.avatarMeta ?? '0#abcDEF123&kti=xx#4#1700000000'),
    },
  });
  return Buffer.from(bytes).toString('base64');
}

test('文字、系统表情、图片和 markdown 都能解成正文片段', () => {
  const message = decodeGuildMessage(
    base64Message({
      seq: 7,
      text: '你好世界',
      faceId: 13,
      imagePath: '0123456789ABCDEF0123456789ABCDEF.jpg',
      markdown: '**加粗**文本',
    }),
  );
  assert.ok(message);
  assert.equal(message.seq, '7');
  assert.equal(message.author, '测试昵称');
  assert.equal(message.time, 1_700_000_000_000);
  assert.deepEqual(
    message.content.map((part) => part.type),
    ['text', 'face', 'image', 'markdown'],
  );
  const image = message.content.find((part) => part.type === 'image');
  assert.equal(image?.type, 'image');
  if (image?.type === 'image') {
    assert.equal(
      image.url,
      'https://gchat.qpic.cn/gchatpic_new/0/0-0-0123456789ABCDEF0123456789ABCDEF/0',
    );
    assert.equal(image.width, 640);
  }
  assert.equal(
    message.avatarUrl,
    'https://thirdqq.qlogo.cn/g?b=oidb&k=abcDEF123&kti=xx&s=140&t=1700000000',
  );
});

test('serviceType 46 和其它交互消息降级为占位片段', () => {
  const message = decodeGuildMessage(
    base64Message({ seq: 8, text: '点我', markdown: '', serviceType: 46 }),
  );
  assert.ok(message);
  // markdown 为空时不会产出空片段，交互消息统一降级。
  assert.deepEqual(message.content, [
    { type: 'text', text: '点我' },
    { type: 'unsupported', label: '[交互消息]' },
  ]);
});

test('撤回状态与系统消息标记', () => {
  const recalled = decodeGuildMessage(base64Message({ seq: 9, text: '旧消息', visibility: 2 }));
  assert.equal(recalled?.visibility, 2);
  const system = decodeGuildMessage(base64Message({ seq: 10, text: '成员加入', msgType: 3841 }));
  assert.equal(system?.system, true);
});

test('坏数据不抛异常，直接丢弃', () => {
  assert.equal(decodeGuildMessage(''), null);
  assert.equal(decodeGuildMessage('not-base64-at-all'), null);
});

test('按频道和子频道拉取消息，并按 seq 升序返回与游标', async (t) => {
  const outbound: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    outbound.push(JSON.parse(String(init.body)));
    const messages = Array.from({ length: 20 }, (_, index) =>
      base64Message({ seq: 100 - index, text: `第 ${100 - index} 条` }),
    );
    return Response.json({
      retcode: 0,
      data: {
        channel_msg_rsp: {
          rpt_channel_msg: [{ channel_id: '456', rpt_msgs: messages }],
        },
      },
    });
  });
  const paramsOf = (index: number) => {
    const body = outbound[index] as {
      get_channel_msg_req: { rpt_channel_params: { channel_id: string; begin_seq: string }[] };
    };
    return body.get_channel_msg_req.rpt_channel_params[0]!;
  };
  const page = await getGuildMessages(credential, { guild: '123', channelId: '456' });
  assert.equal(page.items.length, 20);
  // 服务端按新到旧返回，这里翻成从旧到新。
  assert.deepEqual(
    page.items.map((item) => item.seq),
    Array.from({ length: 20 }, (_, index) => String(index + 81)),
  );
  assert.deepEqual(page.next, { endSeq: '81' });
  assert.equal(paramsOf(0).channel_id, '456');
  assert.equal(paramsOf(0).begin_seq, '0');

  await getGuildMessages(credential, { guild: '123', channelId: '456' }, { endSeq: '81' });
  assert.equal(paramsOf(1).begin_seq, '81');
});

test('频道短号不能用于消息拉取', async () => {
  await assert.rejects(
    getGuildMessages(credential, { guild: 'hellogithub', channelId: '456' }),
    /内部频道 ID/,
  );
});
