import assert from 'node:assert/strict';
import test from 'node:test';
import { decode, encode } from '../src/protobuf';
import { GetUserStep, ReportSteps, type ReportStepsParams } from '../src/sports';

const params: ReportStepsParams = {
  data: [
    { time: 1796918400, steps: 0 },
    { time: 1796990817, steps: 3064 },
  ],
  model: 'test-model',
  imei: 'test-device',
};

test('查询使用指定 QQ 号和 type=1，解析零步数与卡片', async () => {
  const nt = {
    sendPacket: async (id: number, cmd: string, bytes: Uint8Array) => {
      assert.equal(id, 7);
      assert.equal(cmd, GetUserStep.cmd);
      assert.equal(Buffer.from(bytes).toString('hex'), '08914e1001');
      return encode(GetUserStep.respSchema, {
        info: { uin: 10001, wording: '今日0步', jumpUrl: 'mqqapi://test' },
        card: { type: 2, wording: '今日0步', token: 'test-token', date: '20261211' },
        notice: '测试提示',
      });
    },
  };
  assert.deepEqual(await GetUserStep.invoke(nt, 7, { uin: '10001' }), {
    uin: '10001',
    steps: 0,
    wording: '今日0步',
    jumpUrl: 'mqqapi://test',
    card: { type: 2, wording: '今日0步', token: 'test-token', date: '20261211' },
    notice: '测试提示',
  });
  await assert.rejects(
    GetUserStep.invoke(
      {
        sendPacket: async () => encode(GetUserStep.respSchema, { info: { uin: 10001 } }),
      },
      7,
      { uin: 10002 },
    ),
    /匹配/,
  );
});

test('上报编码包含 Android 头、JSON 元数据和多日记录，成功回执正常解析', async () => {
  const nt = {
    sendPacket: async (id: number, cmd: string, bytes: Uint8Array, sign?: boolean) => {
      assert.equal(id, 7);
      assert.equal(cmd, 'yundong_report.steps');
      assert.equal(sign, false);
      assert.equal(
        Buffer.from(bytes).subarray(0, 16).toString('hex'),
        '0a0e086d120231331a06392e332e3735',
      );
      const request = decode(ReportSteps.reqSchema, bytes);
      assert.deepEqual(JSON.parse(request.json as string), {
        oauth_consumer_key: 1002,
        data: params.data.map((record) => ({ type: 1, ...record })),
        version: '9.3.75',
        lastRecordTime: 0,
        model: 'test-model',
        zone: 'GMT+08:00 Asia/Shanghai',
        imei: 'test-device',
        mode: 1,
        stepSource: 0,
        foreground: 1,
      });
      return Buffer.from('12137b22636f6465223a302c226d7367223a22227d', 'hex');
    },
  };
  assert.deepEqual(await ReportSteps.invoke(nt, 7, params), { code: 0, msg: '' });
});

test('缺失、损坏和业务失败回包不视为成功', () => {
  for (const json of [undefined, '', '{}', 'null', '{"code":"0","msg":""}'])
    assert.throws(() => ReportSteps.deserialize({ json }));
  assert.throws(
    () => ReportSteps.deserialize({ json: '{"code":12,"msg":"denied"}' }),
    /12.*denied/,
  );
  assert.throws(() => GetUserStep.deserialize({}), /缺少/);
});

test('非法账号和步数在发包前失败', () => {
  for (const uin of ['', '0', '-1', '1.2', '18446744073709551616', Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => GetUserStep.serialize({ uin }));
  for (const data of [
    [],
    [{ time: Date.now(), steps: 1 }],
    [{ time: 1, steps: -1 }],
    [{ time: 1, steps: NaN }],
  ])
    assert.throws(() => ReportSteps.serialize({ ...params, data }));
  assert.throws(() => ReportSteps.serialize({ ...params, imei: '' }));
});
