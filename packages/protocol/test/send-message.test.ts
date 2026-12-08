import assert from 'node:assert/strict';
import test from 'node:test';
import { NTV2_UPLOAD_REQ_TOP, NTV2_UPLOAD_RESP_TOP } from '../src/highway/ntv2-schemas';
import { decodeMessage, type RawMessageBody } from '../src/msg/decode';
import { MSG_CONTENT, PUSH_MSG_BODY } from '../src/msg/schemas';
import { buildSendRequest, buildSendRequestWithMedia } from '../src/msg/send';
import { buildSendElemsWithMedia } from '../src/msg/send-elements';
import { ROUTING_HEAD, SEND_MESSAGE_REQUEST } from '../src/msg/send-schemas';
import { decode, encode } from '../src/protobuf';

test('PbSendMsg 私聊纯文本按 QQ 编码 UID 路由、零值与装扮元素', async () => {
  const params = {
    userUin: 123,
    userUid: 'u_test',
    elements: [{ kind: 'text' as const, textContent: 'hi' }],
    clientSequence: 5,
    random: 7,
    msgFlag: 123,
  };

  const requestHead = '0a0a0a081206755f746573741206080110001800';
  const remainingFields =
    'c80200980302a00308b00300b80300c00300b80402c00400' +
    'ca040a0800100018002000380080060012044a02080012060a040a026869200528073202087b';

  // 核对字号字段 37.19.15 和 37.19.34、显式零值以及两个请求构造入口。
  for (const { dress, bodyStart, sizeField = '900200' } of [
    { dress: undefined, bodyStart: '1a580a561246aa024308008001008801009a013878808004' },
    {
      dress: { fontId2Raw: 0x01010000 },
      bodyStart: '1a590a571247aa024408008001008801009a01397880808408',
    },
    {
      dress: { fontId2Raw: 0x00020acd, fontSizeRaw: 2000 },
      bodyStart: '1a590a571247aa024408008001008801009a013978cd9508',
      sizeField: '9002d00f',
    },
  ]) {
    const expected = `${requestHead}${bodyStart}c80100f00100f80100${sizeField}${remainingFields}`;
    const input = { ...params, dress };
    assert.equal(Buffer.from(buildSendRequest(input).bytes).toString('hex'), expected);
    const { bytes } = await buildSendRequestWithMedia(input);
    assert.equal(Buffer.from(bytes).toString('hex'), expected);
  }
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

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000d4944415478da63f8cf000000040001c028d18a0000000049454e44ae426082',
  'hex',
);

function makeFastUploadNtMock() {
  const calls: Array<{ command: number; subCommand: number; body: Uint8Array }> = [];
  const resp = Buffer.from(
    encode(NTV2_UPLOAD_RESP_TOP, {
      respHead: { retCode: 0 },
      upload: {
        msgInfo: {
          msgInfoBody: [{ index: { fileUuid: 'mock-file-uuid' }, fileExist: true }],
        },
      },
    }),
  );
  const nt = {
    async sendOidbPacket(
      _sessionId: number,
      command: number,
      subCommand: number,
      body: Buffer,
    ): Promise<Buffer> {
      calls.push({ command, subCommand, body: new Uint8Array(body) });
      return resp;
    },
    async sendPacket(): Promise<Buffer> {
      throw new Error('fast-upload 场景不应触发 highway 会话请求');
    },
  };
  return { nt, calls };
}

test('群临时会话图片与语音 NTV2 上传请求在 C2CUserInfo tag 3 携带 grpTmp RoutingHead', async () => {
  const { nt, calls } = makeFastUploadNtMock();
  await buildSendRequestWithMedia({
    groupTemp: { groupUin: 654321, toUid: 'u_temp_peer' },
    elements: [
      { kind: 'image', source: TINY_PNG },
      {
        kind: 'record',
        source: new Uint8Array([0x02, 0x23, 0x21, 0x53, 0x49, 0x4c, 0x4b]),
        duration: 2,
      },
    ],
    media: { nt, pid: 1, uin: 10001 },
    clientSequence: 5,
    random: 7,
    msgFlag: 123,
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((c) => [c.command, c.subCommand]),
    [
      [0x11c5, 100],
      [0x126d, 100],
    ],
  );
  for (const call of calls) {
    const req = decode(NTV2_UPLOAD_REQ_TOP, call.body) as {
      reqHead?: {
        scene?: {
          sceneType?: number;
          c2c?: { accountType?: number; targetUid?: string; routingHead?: Uint8Array };
        };
      };
    };
    const scene = req.reqHead?.scene;
    assert.equal(scene?.sceneType, 1);
    assert.equal(scene?.c2c?.accountType, 2);
    assert.equal(scene?.c2c?.targetUid, 'u_temp_peer');
    assert.ok(scene?.c2c?.routingHead && scene.c2c.routingHead.length > 0);
    const routing = decode(ROUTING_HEAD, scene.c2c.routingHead) as {
      grpTmp?: { groupUin?: bigint; toUid?: string };
    };
    assert.deepEqual(routing, {
      grpTmp: { groupUin: 654321n, toUid: 'u_temp_peer' },
    });
  }
});

test('普通好友私聊图片 NTV2 上传请求不携带 C2CUserInfo tag 3 routingHead', async () => {
  const { nt, calls } = makeFastUploadNtMock();
  await buildSendRequestWithMedia({
    userUin: 20002,
    userUid: 'u_friend',
    elements: [{ kind: 'image', source: TINY_PNG }],
    media: { nt, pid: 1, uin: 10001 },
    clientSequence: 5,
    random: 7,
    msgFlag: 123,
  });

  assert.equal(calls.length, 1);
  const req = decode(NTV2_UPLOAD_REQ_TOP, calls[0]!.body) as {
    reqHead?: { scene?: { c2c?: { targetUid?: string; routingHead?: Uint8Array } } };
  };
  assert.equal(req.reqHead?.scene?.c2c?.targetUid, 'u_friend');
  assert.equal(req.reqHead?.scene?.c2c?.routingHead, undefined);
});

test('群临时会话媒体上传缺少 tempGroupId 时在联网前直接报错', async () => {
  const { nt, calls } = makeFastUploadNtMock();
  await assert.rejects(
    () =>
      buildSendElemsWithMedia([{ kind: 'image', source: TINY_PNG }], {
        nt,
        pid: 1,
        uin: 10001,
        scene: 'group-temp',
        userUid: 'u_temp_peer',
      }),
    /tempGroupId/,
  );
  assert.equal(calls.length, 0);
});
