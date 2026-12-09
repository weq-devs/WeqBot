import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DATALINE_FTN_MAGIC,
  parseDatalineBlockAck,
} from '../src/file/dataline-block';
import {
  DATALINE_UPLOAD_CMD,
  DATALINE_UPLOAD_RESPONSE,
  sendDatalineFile,
} from '../src/file/dataline-file';
import { encode } from '../src/protobuf';

function buildAck(flag: number, nextOffset: bigint): Uint8Array {
  const buf = Buffer.alloc(25);
  buf.writeUInt32BE(DATALINE_FTN_MAGIC, 0);
  buf.writeUInt32BE(0, 4);
  buf.writeUInt32BE(0, 8);
  buf.writeUInt32BE(9, 12);
  buf[16] = flag;
  buf.writeUInt32BE(Number(nextOffset & 0xffffffffn), 17);
  buf.writeUInt32BE(Number((nextOffset >> 32n) & 0xffffffffn), 21);
  return buf;
}

function createFakeNt(blockSize: number) {
  return {
    async sendPacket(_pid: number, cmd: string) {
      if (cmd === DATALINE_UPLOAD_CMD) {
        return Buffer.from(
          encode(DATALINE_UPLOAD_RESPONSE, {
            command: 1710,
            upload: {
              retCode: 0,
              uuid: '/00000000-0000-0000-0000-000000000010',
              key: new Uint8Array(16).fill(1),
              fileExists: false,
              blockSize,
              httpsDomain: 'upload.ftn.invalid',
              httpsPort: 443,
            },
          }),
        );
      }
      if (cmd === 'MessageSvc.PbSendMsg') {
        return Buffer.from([0x08, 0x00, 0x18, 0x01]);
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    },
  };
}

test('parseDatalineBlockAck 返回 flag、64 位 nextOffset 与原始 hex', () => {
  const ack = parseDatalineBlockAck(buildAck(0, 26_214_400n));
  assert.equal(ack.complete, false);
  assert.equal(ack.flag, 0);
  assert.equal(ack.nextOffset, 26_214_400n);
  assert.match(ack.rawHex, /^abcd9876/);
});

test('sendDatalineFile 跟随 FTN 服务端检查点回退偏移续传并完成发送', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'weq-dataline-ftn-'));
  const filePath = path.join(dir, 'video.mp4');
  const payload = Buffer.alloc(300, 0x42);
  await writeFile(filePath, payload);
  const originalFetch = globalThis.fetch;
  const seenOffsets: number[] = [];
  const progress: number[] = [];
  let rolledBack = false;
  try {
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const body = Buffer.from(init?.body as Uint8Array);
      const keyLen = body.readUInt16BE(16);
      const shaLen = body.readUInt16BE(18 + keyLen);
      const metaAt = 20 + keyLen + shaLen;
      const offset = body.readUInt32BE(metaAt + 4);
      const len = body.readUInt32BE(metaAt + 8);
      seenOffsets.push(offset);
      const end = offset + len;
      if (!rolledBack && offset === 200) {
        rolledBack = true;
        return new Response(buildAck(0, 100n), { status: 200 });
      }
      const complete = end >= payload.length;
      return new Response(buildAck(complete ? 1 : 0, BigInt(end)), { status: 200 });
    }) as typeof fetch;
    const result = await sendDatalineFile(createFakeNt(176) as never, 1, {
      target: {
        selfUin: 10001,
        selfUid: 'u_self',
        deviceUid: 'u_l7jpPIZxQo0mzJwoEt-SKw',
        terminalType: 3,
      },
      filePath,
      onProgress: (confirmed) => progress.push(confirmed),
    });
    assert.equal(result.sent, true);
    assert.equal(result.fastUpload, false);
    assert.equal(result.uploadedBytes, 300);
    assert.deepEqual(seenOffsets, [0, 100, 200, 100, 200]);
    assert.deepEqual(progress, [100, 200, 200, 300]);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test('sendDatalineFile 服务端持续回退且无净推进时在上限后报错退出', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'weq-dataline-ftn-stall-'));
  const filePath = path.join(dir, 'stall.mp4');
  await writeFile(filePath, Buffer.alloc(300, 0x41));
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(buildAck(0, 0n), { status: 200 })) as typeof fetch;
    await assert.rejects(
      sendDatalineFile(createFakeNt(176) as never, 1, {
        target: {
          selfUin: 10001,
          selfUid: 'u_self',
          deviceUid: 'u_l7jpPIZxQo0mzJwoEt-SKw',
          terminalType: 3,
        },
        filePath,
      }),
      /多次回退偏移/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
  }
});
