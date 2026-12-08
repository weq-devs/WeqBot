import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { copyForwardFile, publishForwardedFile } from '../src/file/file-forward';
import { sendPrivateFile } from '../src/file/file-send';
import { NTV2_UPLOAD_REQ_TOP, NTV2_UPLOAD_RESP_TOP } from '../src/highway/ntv2-schemas';
import {
  buildSendC2cFileRequest,
  buildSendRequest,
  buildSendRequestWithMedia,
} from '../src/msg/send';
import {
  SEND_LONG_MSG_REQ,
  SEND_LONG_MSG_RESP,
  SSO_SEND_LONG_MSG_CMD,
  sendForward,
} from '../src/msg/send-forward';
import {
  BUBBLE_VIDEO_BUSINESS_TYPE,
  ROUTING_HEAD,
  SEND_MESSAGE_REQUEST,
  SEND_MESSAGE_REQUEST_TEMP,
  SEND_MESSAGE_RESPONSE,
} from '../src/msg/send-schemas';
import {
  OIDB_OFFLINE_FILE_FINALIZE_REQ,
  OIDB_OFFLINE_FILE_FINALIZE_RESP,
  OIDB_PRIVATE_FILE_EXT_INFO,
  OIDB_PRIVATE_FILE_UPLOAD_REQ,
  OIDB_PRIVATE_FILE_UPLOAD_RESP,
} from '../src/oidb/file-upload-schemas';
import { GetPrivatePttUrl } from '../src/oidb/group-file/get-ptt-url';
import { GetPrivateVideoUrl } from '../src/oidb/group-file/get-video-url';
import { NTV2_RICH_MEDIA_REQ } from '../src/oidb/media-schemas';
import { decode, encode, message } from '../src/protobuf';

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000d4944415478da63f8cf000000040001c028d18a0000000049454e44ae426082',
  'hex',
);

// 极简合法 MP4 头（仅用于离线触发视频/泡泡视频上传申请编码）
const TINY_MP4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');

test('NTV2 私聊语音/视频下载在群临时会话携带 C2CUserInfo tag 3，普通私聊不携带', () => {
  const node = { fileUuid: 'uuid-media-1', fileName: 'clip.bin' };

  const tempPttBytes = encode(
    GetPrivatePttUrl.reqSchema,
    GetPrivatePttUrl.serialize({
      selfUid: 'u_self',
      peerUid: 'u_temp_peer',
      tempGroupId: 654321,
      node,
    }),
  );
  const decodedTempPtt = decode(NTV2_RICH_MEDIA_REQ, tempPttBytes) as {
    reqHead?: {
      scene?: { c2c?: { accountType?: number; targetUid?: string; routingHead?: Uint8Array } };
    };
  };
  assert.equal(decodedTempPtt.reqHead?.scene?.c2c?.accountType, 2);
  assert.equal(decodedTempPtt.reqHead?.scene?.c2c?.targetUid, 'u_self');
  assert.ok(decodedTempPtt.reqHead?.scene?.c2c?.routingHead);
  assert.deepEqual(decode(ROUTING_HEAD, decodedTempPtt.reqHead.scene.c2c.routingHead), {
    grpTmp: { groupUin: 654321n, toUid: 'u_temp_peer' },
  });

  const tempVideoBytes = encode(
    GetPrivateVideoUrl.reqSchema,
    GetPrivateVideoUrl.serialize({
      selfUid: 'u_self',
      tempGroupId: 987654,
      node,
    }),
  );
  const decodedTempVideo = decode(NTV2_RICH_MEDIA_REQ, tempVideoBytes) as {
    reqHead?: { scene?: { c2c?: { routingHead?: Uint8Array } } };
  };
  assert.ok(decodedTempVideo.reqHead?.scene?.c2c?.routingHead);
  assert.deepEqual(decode(ROUTING_HEAD, decodedTempVideo.reqHead.scene.c2c.routingHead), {
    grpTmp: { groupUin: 987654n, toUid: 'u_self' },
  });

  const customHead = encode(ROUTING_HEAD, { grpTmp: { groupUin: 112233, toUid: 'u_explicit' } });
  const customVideoBytes = encode(
    GetPrivateVideoUrl.reqSchema,
    GetPrivateVideoUrl.serialize({
      selfUid: 'u_self',
      tempGroupId: 987654,
      c2cRoutingHead: customHead,
      node,
    }),
  );
  const decodedCustom = decode(NTV2_RICH_MEDIA_REQ, customVideoBytes) as {
    reqHead?: { scene?: { c2c?: { routingHead?: Uint8Array } } };
  };
  assert.deepEqual(decodedCustom.reqHead?.scene?.c2c?.routingHead, customHead);

  // 普通私聊反例：不带 tag 3
  for (const bytes of [
    encode(GetPrivatePttUrl.reqSchema, GetPrivatePttUrl.serialize({ selfUid: 'u_self', node })),
    encode(GetPrivateVideoUrl.reqSchema, GetPrivateVideoUrl.serialize({ selfUid: 'u_self', node })),
  ]) {
    const decoded = decode(NTV2_RICH_MEDIA_REQ, bytes) as {
      reqHead?: { scene?: { c2c?: { targetUid?: string; routingHead?: Uint8Array } } };
    };
    assert.equal(decoded.reqHead?.scene?.c2c?.targetUid, 'u_self');
    assert.equal(decoded.reqHead?.scene?.c2c?.routingHead, undefined);
  }

  assert.throws(
    () => GetPrivatePttUrl.serialize({ selfUid: 'u_self', tempGroupId: 0, node }),
    /tempGroupId/,
  );
});

test('群临时会话泡泡视频上传在 0x11e9_100 携带 grpTmp RoutingHead 且生成 businessType=14', async () => {
  const oidbCalls: Array<{ cmd: number; sub: number; body: Uint8Array }> = [];
  const nt = {
    async sendOidbPacket(_pid: number, cmd: number, sub: number, body: Buffer): Promise<Buffer> {
      oidbCalls.push({ cmd, sub, body: new Uint8Array(body) });
      return Buffer.from(
        encode(NTV2_UPLOAD_RESP_TOP, {
          respHead: { retCode: 0 },
          upload: {
            msgInfo: {
              msgInfoBody: [
                { index: { fileUuid: 'mock-video-uuid' }, fileExist: true },
                { index: { fileUuid: 'mock-cover-uuid' }, fileExist: true },
              ],
            },
          },
        }),
      );
    },
    async sendPacket(): Promise<Buffer> {
      throw new Error('fast-upload 场景不应触发 highway');
    },
  };

  const built = await buildSendRequestWithMedia({
    groupTemp: { groupUin: 654321, toUid: 'u_temp_peer' },
    elements: [
      {
        kind: 'bubbleVideo',
        source: TINY_MP4,
        coverSource: TINY_PNG,
        duration: 3,
        templateName: 'video_penguin_dance',
      },
    ],
    media: { nt, pid: 1, uin: 10001 },
    clientSequence: 9,
    random: 11,
    msgFlag: 1700000000,
  });

  assert.equal(built.scene, 'group-temp');
  assert.equal(oidbCalls.length, 1);
  assert.deepEqual([oidbCalls[0]!.cmd, oidbCalls[0]!.sub], [0x11e9, 100]);
  const uploadReq = decode(NTV2_UPLOAD_REQ_TOP, oidbCalls[0]!.body) as {
    reqHead?: { scene?: { c2c?: { targetUid?: string; routingHead?: Uint8Array } } };
  };
  assert.equal(uploadReq.reqHead?.scene?.c2c?.targetUid, 'u_temp_peer');
  assert.ok(uploadReq.reqHead?.scene?.c2c?.routingHead);
  assert.deepEqual(decode(ROUTING_HEAD, uploadReq.reqHead.scene.c2c.routingHead), {
    grpTmp: { groupUin: 654321n, toUid: 'u_temp_peer' },
  });

  const decodedPb = decode(SEND_MESSAGE_REQUEST_TEMP, built.bytes) as {
    routingHead?: { grpTmp?: { groupUin?: bigint; toUid?: string } };
    messageBody?: { richText?: { elems?: Array<{ commonElem?: { businessType?: number } }> } };
  };
  assert.deepEqual(decodedPb.routingHead?.grpTmp, {
    groupUin: 654321n,
    toUid: 'u_temp_peer',
  });
  assert.equal(
    decodedPb.messageBody?.richText?.elems?.[0]?.commonElem?.businessType,
    BUBBLE_VIDEO_BUSINESS_TYPE,
  );
});

test('群临时会话合并转发透传内嵌图片与文件的群临时信息，普通私聊不带临时字段', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'weq-group-temp-fwd-'));
  const sampleFile = path.join(dir, 'note.txt');
  await writeFile(sampleFile, 'hello group temp forward');

  try {
    const oidbCalls: Array<{ cmd: number; sub: number; body: Uint8Array }> = [];
    const packetCalls: Array<{ cmd: string; body: Uint8Array }> = [];
    const nt = {
      async sendOidbPacket(_pid: number, cmd: number, sub: number, body: Buffer): Promise<Buffer> {
        oidbCalls.push({ cmd, sub, body: new Uint8Array(body) });
        if (cmd === 0x11c5 && sub === 100) {
          return Buffer.from(
            encode(NTV2_UPLOAD_RESP_TOP, {
              respHead: { retCode: 0 },
              upload: {
                msgInfo: {
                  msgInfoBody: [{ index: { fileUuid: 'fwd-img-uuid' }, fileExist: true }],
                },
              },
            }),
          );
        }
        if (cmd === 0xe37 && sub === 1700) {
          return Buffer.from(
            encode(OIDB_PRIVATE_FILE_UPLOAD_RESP, {
              upload: {
                retCode: 0,
                uuid: 'fwd-file-uuid',
                boolFileExist: true,
                fileAddon: 'fwd-file-crc',
              },
            }),
          );
        }
        if (cmd === 0xe37 && sub === 800) {
          return Buffer.from(
            encode(OIDB_OFFLINE_FILE_FINALIZE_RESP, { command: 800, body: { field10: 0 } }),
          );
        }
        throw new Error(`unexpected oidb 0x${cmd.toString(16)}_${sub}`);
      },
      async sendPacket(_pid: number, cmd: string, body: Buffer): Promise<Buffer> {
        packetCalls.push({ cmd, body: new Uint8Array(body) });
        if (cmd === SSO_SEND_LONG_MSG_CMD) {
          return Buffer.from(encode(SEND_LONG_MSG_RESP, { result: { resId: 'res-group-temp-1' } }));
        }
        throw new Error(`unexpected packet ${cmd}`);
      },
    };

    const fwd = await sendForward(nt, 1, {
      groupTemp: { groupUin: 654321, toUid: 'u_temp_peer' },
      peerUin: 888999,
      selfUin: 10001,
      selfUid: 'u_self',
      nodes: [
        {
          userUin: 10001,
          nickname: 'Tester',
          elements: [{ kind: 'image', source: TINY_PNG }],
        },
        {
          userUin: 888999,
          nickname: 'Peer',
          elements: [{ kind: 'file', source: sampleFile }],
        },
      ],
    });

    assert.equal(fwd.scene, 'group-temp');
    assert.equal(fwd.resId, 'res-group-temp-1');
    assert.equal(packetCalls.length, 1);
    assert.equal(packetCalls[0]!.cmd, SSO_SEND_LONG_MSG_CMD);

    const longReq = decode(SEND_LONG_MSG_REQ, packetCalls[0]!.body) as {
      info?: { type?: number; uid?: { uid?: string }; groupUin?: number };
    };
    assert.equal(longReq.info?.type, 1);
    assert.equal(longReq.info?.uid?.uid, 'u_self');
    assert.equal(longReq.info?.groupUin, undefined);

    const imgCall = oidbCalls.find((c) => c.cmd === 0x11c5 && c.sub === 100);
    assert.ok(imgCall);
    const imgReq = decode(NTV2_UPLOAD_REQ_TOP, imgCall.body) as {
      reqHead?: { scene?: { c2c?: { routingHead?: Uint8Array } } };
    };
    assert.deepEqual(decode(ROUTING_HEAD, imgReq.reqHead!.scene!.c2c!.routingHead!), {
      grpTmp: { groupUin: 654321n, toUid: 'u_temp_peer' },
    });

    const fileUploadCall = oidbCalls.find((c) => c.cmd === 0xe37 && c.sub === 1700);
    assert.ok(fileUploadCall);
    const fileReq = decode(OIDB_PRIVATE_FILE_UPLOAD_REQ, fileUploadCall.body) as {
      extInfo?: { groupTemp?: { type?: number; info?: { groupCode?: bigint; peerUin?: bigint } } };
    };
    assert.deepEqual(fileReq.extInfo, {
      groupTemp: { type: 1, info: { groupCode: 654321n, peerUin: 888999n } },
    });

    // 外层发合并转发卡片走 groupTemp 路由
    const cardMsg = buildSendRequest({
      groupTemp: { groupUin: 654321, toUid: 'u_temp_peer' },
      elements: [{ kind: 'forward', resId: fwd.resId, ...fwd.card }],
      clientSequence: 3,
      random: 4,
      msgFlag: 1700000001,
    });
    const decodedCard = decode(SEND_MESSAGE_REQUEST_TEMP, cardMsg.bytes) as {
      routingHead?: { grpTmp?: { groupUin?: bigint; toUid?: string } };
    };
    assert.deepEqual(decodedCard.routingHead?.grpTmp, {
      groupUin: 654321n,
      toUid: 'u_temp_peer',
    });

    // 普通私聊合并转发反例：不带临时字段
    oidbCalls.length = 0;
    packetCalls.length = 0;
    await sendForward(nt, 1, {
      userUin: 20002,
      userUid: 'u_friend',
      selfUin: 10001,
      selfUid: 'u_self',
      nodes: [{ elements: [{ kind: 'image', source: TINY_PNG }] }],
    });
    const friendImgCall = oidbCalls.find((c) => c.cmd === 0x11c5 && c.sub === 100);
    assert.ok(friendImgCall);
    const friendImgReq = decode(NTV2_UPLOAD_REQ_TOP, friendImgCall.body) as {
      reqHead?: { scene?: { c2c?: { routingHead?: Uint8Array } } };
    };
    assert.equal(friendImgReq.reqHead?.scene?.c2c?.routingHead, undefined);

    // 目标冲突校验
    await assert.rejects(
      () =>
        sendForward(nt, 1, {
          groupId: 123,
          groupTemp: { groupUin: 654321, toUid: 'u_temp_peer' },
          selfUin: 10001,
          selfUid: 'u_self',
          nodes: [{ elements: [{ kind: 'text', textContent: 'hi' }] }],
        }),
      /只能指定一个目标/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('群临时会话发文件：0xE37_1700 携带 tag 99999 -> 93000，PbSendMsg 走 trans0x211 + c2cType=2/serviceType=0/groupCode', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'weq-group-temp-file-'));
  const sampleFile = path.join(dir, 'doc.txt');
  await writeFile(sampleFile, 'group temp file content');

  try {
    const oidbCalls: Array<{ cmd: number; sub: number; body: Uint8Array }> = [];
    const pbCalls: Array<{ cmd: string; body: Uint8Array }> = [];
    const nt = {
      async sendOidbPacket(_pid: number, cmd: number, sub: number, body: Buffer): Promise<Buffer> {
        oidbCalls.push({ cmd, sub, body: new Uint8Array(body) });
        if (cmd === 0xe37 && sub === 1700) {
          return Buffer.from(
            encode(OIDB_PRIVATE_FILE_UPLOAD_RESP, {
              upload: {
                retCode: 0,
                uuid: '/file-uuid-temp',
                boolFileExist: true,
                fileAddon: 'crc-temp',
              },
            }),
          );
        }
        if (cmd === 0xe37 && sub === 800) {
          return Buffer.from(
            encode(OIDB_OFFLINE_FILE_FINALIZE_RESP, {
              command: 800,
              body: { field10: 0, metadata: { field3: 1, timestamp1: 1700000000 } },
            }),
          );
        }
        throw new Error(`unexpected oidb 0x${cmd.toString(16)}_${sub}`);
      },
      async sendPacket(_pid: number, cmd: string, body: Buffer): Promise<Buffer> {
        pbCalls.push({ cmd, body: new Uint8Array(body) });
        return Buffer.from(
          encode(SEND_MESSAGE_RESPONSE, { result: 0, privateSequence: 42, timestamp1: 1700000002 }),
        );
      },
    };

    const res = await sendPrivateFile(nt, 1, {
      userUid: 'u_temp_peer',
      selfUid: 'u_self',
      selfUin: 10001,
      tempGroupId: 654321,
      peerUin: 888999,
      filePath: sampleFile,
    });

    assert.equal(res.sent, true);
    assert.equal(res.receipt?.scene, 'group-temp');
    assert.equal(oidbCalls.length, 2);
    assert.deepEqual(
      oidbCalls.map((c) => [c.cmd, c.sub]),
      [
        [0xe37, 1700],
        [0xe37, 800],
      ],
    );

    const uploadReq = decode(OIDB_PRIVATE_FILE_UPLOAD_REQ, oidbCalls[0]!.body) as {
      extInfo?: { groupTemp?: { type?: number; info?: { groupCode?: bigint; peerUin?: bigint } } };
    };
    assert.deepEqual(uploadReq.extInfo, {
      groupTemp: { type: 1, info: { groupCode: 654321n, peerUin: 888999n } },
    });

    // 0xE37_800 finalize 保持与普通私聊一致
    const finalizeReq = decode(OIDB_OFFLINE_FILE_FINALIZE_REQ, oidbCalls[1]!.body) as {
      subCommand?: number;
      body?: { senderUid?: string; receiverUid?: string; fileUuid?: string; fileHash?: string };
    };
    assert.equal(finalizeReq.subCommand, 800);
    assert.deepEqual(finalizeReq.body, {
      senderUid: 'u_self',
      receiverUid: 'u_temp_peer',
      fileUuid: '/file-uuid-temp',
      fileHash: 'crc-temp',
    });

    // PbSendMsg: trans0x211 + c2cType=2 + serviceType=0 (显式编码) + groupCode
    assert.equal(pbCalls.length, 1);
    const pbReq = decode(SEND_MESSAGE_REQUEST_TEMP, pbCalls[0]!.body) as {
      routingHead?: {
        trans0x211?: {
          ccCmd?: number;
          c2cType?: number;
          serviceType?: number;
          uid?: string;
          groupCode?: bigint;
        };
      };
      contentHead?: { type?: number; subType?: number; c2cCmd?: number };
    };
    assert.deepEqual(pbReq.routingHead?.trans0x211, {
      ccCmd: 4,
      c2cType: 2,
      serviceType: 0,
      uid: 'u_temp_peer',
      groupCode: 654321n,
    });
    assert.deepEqual(pbReq.contentHead, { type: 1, subType: 0, c2cCmd: 0 });

    // 普通好友私聊反例：0xE37_1700 无 tag 99999，PbSendMsg trans0x211 无临时字段
    oidbCalls.length = 0;
    pbCalls.length = 0;
    const friendRes = await sendPrivateFile(nt, 1, {
      userUid: 'u_friend',
      selfUid: 'u_self',
      selfUin: 10001,
      filePath: sampleFile,
    });
    assert.equal(friendRes.receipt?.scene, 'c2c');
    const friendUploadReq = decode(OIDB_PRIVATE_FILE_UPLOAD_REQ, oidbCalls[0]!.body) as {
      extInfo?: unknown;
    };
    assert.equal(friendUploadReq.extInfo, undefined);

    const friendPbReq = decode(SEND_MESSAGE_REQUEST, pbCalls[0]!.body) as {
      routingHead?: {
        trans0x211?: {
          ccCmd?: number;
          c2cType?: number;
          serviceType?: number;
          uid?: string;
          groupCode?: bigint;
        };
      };
    };
    assert.deepEqual(friendPbReq.routingHead?.trans0x211, {
      ccCmd: 4,
      uid: 'u_friend',
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildSendC2cFileRequest 校验非法 tempGroupId 且支持群临时会话文件转发（0xE37_700 + PbSendMsg）', async () => {
  assert.throws(
    () =>
      buildSendC2cFileRequest({
        userUid: 'u_temp_peer',
        tempGroupId: -1,
        fileExtra: new Uint8Array([1, 2, 3]),
      }),
    /tempGroupId/,
  );

  const pbCalls: Uint8Array[] = [];
  const nt = {
    async sendOidbPacket(_pid: number, cmd: number, sub: number, bytes: Buffer): Promise<Buffer> {
      assert.deepEqual([cmd, sub], [0xe37, 700]);
      const req = decode(
        message([{ name: 'extInfo', tag: 99999, type: OIDB_PRIVATE_FILE_EXT_INFO }]),
        bytes,
      ) as {
        extInfo?: {
          groupTemp?: { type?: number; info?: { groupCode?: bigint; peerUin?: bigint } };
        };
      };
      assert.deepEqual(req.extInfo, {
        groupTemp: { type: 1, info: { groupCode: 654321n } },
      });
      return Buffer.from('4a0c9203036e6577e20303637263', 'hex');
    },
    async sendPacket(_pid: number, _cmd: string, body: Buffer): Promise<Buffer> {
      pbCalls.push(new Uint8Array(body));
      return Buffer.from(encode(SEND_MESSAGE_RESPONSE, { result: 0, privateSequence: 7 }));
    },
  };

  const target = { userUid: 'u_temp_peer', tempGroupId: 654321 };
  const copied = await copyForwardFile(
    nt,
    1,
    { fileId: 'old', fileName: 'a.txt', fileSize: 17 },
    'u_self',
    target,
  );
  const published = await publishForwardedFile(nt, 1, target, copied);
  assert.equal(published.ok, true);
  assert.equal(pbCalls.length, 1);
  const decodedPb = decode(SEND_MESSAGE_REQUEST_TEMP, pbCalls[0]!) as {
    routingHead?: { trans0x211?: { c2cType?: number; serviceType?: number; groupCode?: bigint } };
  };
  assert.equal(decodedPb.routingHead?.trans0x211?.c2cType, 2);
  assert.equal(decodedPb.routingHead?.trans0x211?.serviceType, 0);
  assert.equal(decodedPb.routingHead?.trans0x211?.groupCode, 654321n);
});
