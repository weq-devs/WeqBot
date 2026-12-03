import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeMessage, type RawMessageBody } from '../src/msg/decode';
import { MSG_CONTENT, PUSH_MSG_BODY } from '../src/msg/schemas';
import { buildSendRequest, buildSendRequestWithMedia } from '../src/msg/send';
import { SEND_MESSAGE_REQUEST } from '../src/msg/send-schemas';
import { decode, encode } from '../src/protobuf';

test('PbSendMsg private text uses UID routing and encodes the zero ContentHead fields', async () => {
  const { bytes } = await buildSendRequestWithMedia({
    userUin: 123,
    userUid: 'u_test',
    elements: [{ kind: 'text', textContent: 'hi' }],
    clientSequence: 5,
    random: 7,
    msgFlag: 123,
  });

  assert.equal(
    Buffer.from(bytes).toString('hex'),
    '0a0a0a081206755f7465737412060801100018001a0a0a0812060a040a026869200528073202087b',
  );
});

test('经典表情 0 显式写入发送包，并在回读时保留 ID', () => {
  const { bytes } = buildSendRequest({
    userUin: 123,
    userUid: 'u_test',
    elements: [
      { kind: 'text', textContent: 'hi' },
      { kind: 'face', faceId: 0 },
      { kind: 'face', faceId: 14 },
    ],
    clientSequence: 5,
    random: 7,
    msgFlag: 123,
  });
  const body = decode(SEND_MESSAGE_REQUEST, bytes).messageBody as RawMessageBody['body'];
  assert.deepEqual(
    body?.richText?.elems?.map((elem) => elem.face),
    [undefined, { index: 0 }, { index: 14 }],
  );
  assert.deepEqual(decodeMessage(encode(PUSH_MSG_BODY, { body })).elements, [
    { kind: 'text', textContent: 'hi' },
    { kind: 'face', faceId: 0, subType: 1 },
    { kind: 'face', faceId: 14, subType: 1 },
  ]);
});

test('回读旧发送包中的空 Elem.face 时恢复经典表情 0', () => {
  // PushMsgBody.body.richText.elems[0].face，旧编码未写 index。
  const oldFace = Buffer.from('1a060a0412021200', 'hex');
  assert.deepEqual(decodeMessage(oldFace).elements, [{ kind: 'face', faceId: 0, subType: 1 }]);
});

test('私聊文件接收回执和普通文件使用相同载荷但投影为不同元素', () => {
  const contentHead = { msgType: 529, subType: 4, c2cCmd: 4 };
  const file = { fileType: 1, fileName: 'notes.txt', fileSize: 1024n, fileUuid: 'transfer-id' };
  const decodeFile = (head: RawMessageBody['contentHead'], subcmd: number) =>
    decodeMessage(
      encode(PUSH_MSG_BODY, {
        contentHead: head,
        body: { msgContent: encode(MSG_CONTENT, { notOnlineFile: { ...file, subcmd } }) },
      }),
    ).elements[0];
  assert.deepEqual(decodeFile(contentHead, 2), {
    kind: 'grayTipFileRecv',
    subType: 10,
    fileName: 'notes.txt',
    fileSize: 1024,
    fileToken: 'transfer-id',
  });
  assert.equal(decodeFile(contentHead, 1)?.kind, 'file');
  assert.equal(decodeFile({ ...contentHead, c2cCmd: 0 }, 2)?.kind, 'file');
});

test('新版小表情与超级表情回读保留编号、外显名称和类型', () => {
  const { bytes } = buildSendRequest({
    userUin: 123,
    userUid: 'u_test',
    elements: [
      { kind: 'face', faceId: 0, smallFace: true, faceText: '/惊讶' },
      { kind: 'face', faceId: 324, smallFace: true, faceText: '/吃糖' },
      {
        kind: 'face',
        faceId: 358,
        superSticker: { packId: '1', stickerId: '33', sourceType: 2, resultId: '4', text: '/骰子' },
      },
    ],
    clientSequence: 5,
    random: 7,
    msgFlag: 123,
  });
  const body = decode(SEND_MESSAGE_REQUEST, bytes).messageBody;
  const faces = decodeMessage(encode(PUSH_MSG_BODY, { body })).elements;
  assert.deepEqual(faces, [
    { kind: 'face', faceId: 0, faceText: '/惊讶', subType: 2 },
    { kind: 'face', faceId: 324, faceText: '/吃糖', subType: 2 },
    { kind: 'face', faceId: 358, faceText: '/骰子', subType: 3, AniStickerId: '33', innerId: '4' },
  ]);
});

test('PbSendMsg group text includes the default dress elements before the text', async () => {
  const { bytes } = await buildSendRequestWithMedia({
    groupId: 123,
    elements: [{ kind: 'text', textContent: 'hi' }],
    clientSequence: 5,
    random: 7,
  });

  assert.equal(
    Buffer.from(bytes).toString('hex'),
    '0a041202087b12060801100018001a580a561246aa024308008001008801009a0138' +
      '78808004c80100f00100f80100900200c80200980302a00308b00300b80300c00300b80402c00400' +
      'ca040a0800100018002000380080060012044a02080012060a040a02686920052807',
  );
});

test('PbSendMsg group messages encode an increasing client sequence by default', () => {
  const params = {
    groupId: 123,
    elements: [{ kind: 'text' as const, textContent: 'hi' }],
    random: 7,
  };
  const first = buildSendRequest(params);
  const second = buildSendRequest(params);

  assert.ok(first.clientSequence > 0);
  assert.equal(second.clientSequence, first.clientSequence + 1);
  assert.equal(decode(SEND_MESSAGE_REQUEST, first.bytes).clientSequence, first.clientSequence);
  assert.equal(decode(SEND_MESSAGE_REQUEST, second.bytes).clientSequence, second.clientSequence);
});

test('引用回复编码并回读 pbReserve 中的 origMsgId / origSenderUid / origReceiverUid / origMsgIndex', () => {
  const origMsgId = (0x0100_0000n << 32n) | 123456n;
  const { bytes } = buildSendRequest({
    userUin: 123,
    userUid: 'u_peer',
    elements: [
      {
        kind: 'reply',
        origMsgSeq: 117,
        origMsgIndex: 19377,
        origMsgId,
        origSenderUin: 10001,
        origSenderUid: 'u_me',
        origReceiverUid: 'u_peer',
        origMsgTime: 1796234930,
        origElements: [{ kind: 'text', textContent: '原文' }],
      },
      { kind: 'text', textContent: '然而' },
    ],
    clientSequence: 50001,
    random: 7,
    msgFlag: 123,
  });
  const body = decode(SEND_MESSAGE_REQUEST, bytes).messageBody as RawMessageBody['body'];
  const decoded = decodeMessage(encode(PUSH_MSG_BODY, { body }));
  assert.deepEqual(decoded.elements, [
    {
      kind: 'reply',
      origMsgSeq: 117,
      origClientSeq: 117,
      origMsgIndex: 19377,
      origMsgId,
      origSenderUin: 10001,
      origSenderUid: 'u_me',
      origReceiverUid: 'u_peer',
      origMsgTime: 1796234930,
      origElements: [{ kind: 'text', textContent: '原文' }],
    },
    { kind: 'text', textContent: '然而' },
  ]);
});
