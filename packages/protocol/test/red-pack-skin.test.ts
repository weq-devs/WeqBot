import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GetRedPackSkin, GetRecommendedRedPackSkins } from '../src/oidb/misc';
import { decode, encode } from '../src/protobuf';

// 脱敏双条目响应，f4 重复出现，分别保留状态 0 与 9。
const response = Buffer.from('0a01742209080110001a036f6e652209080210091a0374776f28c0d102', 'hex');

test('推荐封面请求省略 skin_id，保留 flag=0，走无签名 SSO', async () => {
  const result = await GetRecommendedRedPackSkins.invoke(
    {
      async sendPacket(sessionId, cmd, body, needSign) {
        assert.equal(sessionId, 1);
        assert.equal(cmd, GetRedPackSkin.cmd);
        assert.equal(needSign, false);
        assert.equal(
          Buffer.from(body).toString('hex'),
          '0a2430303030303030302d303030302d303030302d303030302d3030303030303030303030303000',
        );
        return response;
      },
    },
    1,
  );
  assert.equal(result.traceId, 't');
  assert.equal(result.ttl, 43200);
  assert.deepEqual(
    result.skins.map(({ id, name, state }) => ({ id, name, state })),
    [
      { id: 1, name: 'one', state: 0 },
      { id: 2, name: 'two', state: 9 },
    ],
  );
  assert.equal(result.skins[0]!.preview, '');
  assert.deepEqual(result.skins[0]!.background, { flag: 0, url: '', extra: '' });
});

test('推荐列表缺省为空，单皮肤查询仍编码 skin_id', () => {
  assert.deepEqual(
    GetRecommendedRedPackSkins.deserialize(
      decode(GetRecommendedRedPackSkins.respSchema, new Uint8Array()),
    ),
    { traceId: '', skins: [], ttl: 0 },
  );
  const params = GetRedPackSkin.serialize({ skinId: 2686 });
  assert.equal(
    decode(GetRedPackSkin.reqSchema, encode(GetRedPackSkin.reqSchema, params)).skinId,
    2686,
  );
});
