import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GetUserDressUsing } from '../src/oidb/profile/get-user-dress-using';
import { encode } from '../src/protobuf';

test('请求只带 client/scope/targetUin，回包剔除气泡与字体', async () => {
  const reply = encode(GetUserDressUsing.respSchema, {
    items: [
      { appId: 5, itemId: 10014, name: '字体', key: 'font', previewUrl: 'f.jpg' },
      { appId: 2, name: '默认气泡', key: 'bubble', previewUrl: 'b.png' },
      { appId: 23, name: '默认头像', key: 'avatar', previewUrl: 'a.png' },
      {
        appId: 15,
        itemId: 160,
        name: '自定义名片',
        key: 'abc123',
        previewUrl: 'https://example.test/card.jpg',
      },
      {
        appId: 17,
        itemId: 40889,
        name: '晴日鲸鱼',
        key: 'call',
        previewUrl: 'https://example.test/call.jpg',
      },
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
    body: '0a020802100118bae4ed9007',
    needSign: false,
  });
  assert.deepEqual(result, {
    targetUin: 1914401338,
    items: [
      {
        appId: 15,
        itemId: 160,
        name: '自定义名片',
        key: 'abc123',
        previewUrl: 'https://example.test/card.jpg',
      },
      {
        appId: 17,
        itemId: 40889,
        name: '晴日鲸鱼',
        key: 'call',
        previewUrl: 'https://example.test/call.jpg',
      },
    ],
  });
});

test('回包只剩默认气泡/字体时返回空数组', async () => {
  const reply = encode(GetUserDressUsing.respSchema, {
    items: [
      { appId: 2, name: '默认气泡', key: 'bubble' },
      { appId: 5, name: '默认字体', key: 'font' },
    ],
  });
  const nt = { sendPacket: async () => reply };
  const result = await GetUserDressUsing.invoke(nt, 1, { targetUin: 1914401338 });
  assert.deepEqual(result, { targetUin: 1914401338, items: [] });
});

test('拒绝无效 UIN 和空回包', async () => {
  for (const targetUin of [0, -1, 1.5, 0x100000000]) {
    assert.throws(() => GetUserDressUsing.serialize({ targetUin }));
  }
  const nt = { sendPacket: async () => new Uint8Array() };
  await assert.rejects(() => GetUserDressUsing.invoke(nt, 1, { targetUin: 12345 }));
});
