import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GetUserDressUsing } from '../src/oidb/profile/get-user-dress-using';
import { encode } from '../src/protobuf';

test('按最简请求查询目标 UIN，并保留字体选择值', async () => {
  const reply = encode(GetUserDressUsing.respSchema, {
    items: [
      {
        appId: 5,
        itemId: 10014,
        name: '测试字体',
        key: 'abc123',
        previewUrl: 'https://example.test/font.jpg',
      },
      { appId: 2, name: '默认气泡', key: 'default' },
    ],
  });
  let sent: { command: string; body: string; needSign: boolean } | undefined;
  const nt = {
    sendPacket: async (
      _sessionId: number,
      command: string,
      body: Uint8Array,
      needSign: boolean,
    ) => {
      sent = { command, body: Buffer.from(body).toString('hex'), needSign };
      return reply;
    },
  };

  const result = await GetUserDressUsing.invoke(nt, 1, { targetUin: 1914401338 });
  assert.deepEqual(sent, {
    command: GetUserDressUsing.cmd,
    body: '0a020802100118bae4ed9007289e4e',
    needSign: false,
  });
  assert.deepEqual(result, {
    targetUin: 1914401338,
    items: [
      {
        appId: 5,
        itemId: 10014,
        name: '测试字体',
        key: 'abc123',
        previewUrl: 'https://example.test/font.jpg',
      },
      { appId: 2, itemId: 0, name: '默认气泡', key: 'default', previewUrl: '' },
    ],
  });
});

test('拒绝无效 UIN 和空回包', async () => {
  for (const targetUin of [0, -1, 1.5, 0x100000000]) {
    assert.throws(() => GetUserDressUsing.serialize({ targetUin }));
  }
  const nt = { sendPacket: async () => new Uint8Array() };
  await assert.rejects(() => GetUserDressUsing.invoke(nt, 1, { targetUin: 12345 }));
});
