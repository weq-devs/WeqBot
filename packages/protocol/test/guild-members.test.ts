import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getGuildMemberPage, listGuildMembers, searchGuildMembers } from '@weqbot/protocol/guild';

const credential = { uin: '10001', pskey: 'fixture' };
const guildId = '591386364031612875';
const b64 = (value: string) => Buffer.from(value).toString('base64');

test('成员列表合并频道主/管理员/普通成员并按 tinyId 去重', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(
      pathname,
      '/qunng/guild/gotrpc/auth/trpc.group_pro.cmd0xf5b.GetAggregationalMemberList/HandleProcess',
    );
    assert.equal(searchParams.get('bkn') && /^\d+$/.test(searchParams.get('bkn')!), true);
    assert.equal(new Headers(request.headers).get('x-oidb'), '{"uint32_service_type":1}');
    const body = JSON.parse(String(request.body));
    assert.equal(body.uint64_guild_id, guildId);
    assert.equal(body.uint32_get_type, 3);
    assert.equal(body.msg_member_info_filter.uint32_need_member_name, 1);
    return Response.json({
      retcode: 0,
      data: {
        rpt_msg_owner_list: [
          {
            uint64_tinyid: '1',
            bytes_member_name: b64('频道主'),
            bytes_avatar_meta: b64('0#KEYA#4#1700000000'),
            uint32_role: 4,
          },
        ],
        rpt_msg_admin_list: [
          {
            uint64_tinyid: '2',
            bytes_member_name: b64('管理员'),
            bytes_avatar_meta: b64('1#avata/1#0#99'),
          },
        ],
        rpt_msg_normal_member_list: [
          {
            uint64_tinyid: '3',
            bytes_member_name: b64('冷语枫'),
            uint32_role: 1,
            uint32_type: 1,
          },
          { uint64_tinyid: '1', bytes_member_name: b64('重复') },
        ],
      },
    });
  });

  const members = await listGuildMembers(credential, guildId);
  assert.deepEqual(
    members.map(({ tinyId, name, avatarUrl, role }) => ({ tinyId, name, avatarUrl, role })),
    [
      {
        tinyId: '1',
        name: '频道主',
        avatarUrl: 'https://thirdqq.qlogo.cn/g?b=oidb&k=KEYA&s=100&t=1700000000',
        role: 4,
      },
      {
        tinyId: '2',
        name: '管理员',
        avatarUrl: 'https://qqchannel-profile-1251316161.file.myqcloud.com/avata%2F1/100?=99',
        role: null,
      },
      { tinyId: '3', name: '冷语枫', avatarUrl: '', role: 1 },
    ],
  );
});

test('频道成员页保留身份组并原样传回续页游标', async (t) => {
  const target = { guildId, channelId: '30001' };
  const token = b64('v1{"synthetic":"fixture"}');
  const member = (tinyId: string, name: string) => ({
    uint64_tinyid: tinyId,
    bytes_member_name: b64(name),
  });
  const group = (id: string, name: string, rows: ReturnType<typeof member>[]) => ({
    role_id: id,
    name: b64(name),
    rpt_member_list: rows,
  });
  const requests: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, request: RequestInit) => {
    requests.push(JSON.parse(String(request.body)));
    return Response.json({
      retcode: 0,
      data:
        requests.length === 1
          ? {
              role_member_list: [
                group('100', '摄影师', [member('1', '小周'), member('3', '小陈')]),
                group('4', '频道主', [member('1', '小周')]),
                group('5', '子频道管理员', [member('4', '小江')]),
              ],
              rpt_msg_admin_list: [member('2', '小吴')],
              rpt_msg_robot_list: [member('5', '频道助手')],
              rpt_msg_normal_member_list: [member('3', '小陈'), member('6', '小季')],
              uint64_next_index: '3219',
              bytes_trans_buf: token,
              uint32_all_is_finished: 0,
            }
          : {
              rpt_msg_normal_member_list: [member('7', '小丁')],
              uint64_next_index: '6000',
              bytes_trans_buf: token,
              uint32_all_is_finished: 1,
            },
    });
  });

  const first = await getGuildMemberPage(credential, target);
  assert.deepEqual(
    first.items.map(({ tinyId, identity }) => [tinyId, identity.name]),
    [
      ['1', '频道主'],
      ['2', '管理员'],
      ['5', '机器人'],
      ['4', '子频道管理员'],
      ['3', '摄影师'],
      ['6', '普通成员'],
    ],
  );
  assert.deepEqual(first.next, { index: '3219', transBuf: token });
  const second = await getGuildMemberPage(credential, target, first.next!);
  assert.deepEqual(
    second.items.map(({ name }) => name),
    ['小丁'],
  );
  assert.equal(second.next, null);
  assert.equal(requests[0]?.uint64_guild_id, guildId);
  assert.equal(requests[0]?.uint64_channel_id, target.channelId);
  assert.equal(requests[0]?.role_id_index, '2');
  assert.equal(requests[0]?.uint64_start_index, '0');
  assert.equal(requests[0]?.bytes_trans_buf, null);
  assert.equal(requests[1]?.uint64_channel_id, target.channelId);
  assert.equal(requests[1]?.role_id_index, undefined);
  assert.equal(requests[1]?.uint64_start_index, '3219');
  assert.equal(requests[1]?.bytes_trans_buf, token);
});

test('成员搜索走 member_search_interface，昵称直接取回', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    const { pathname } = new URL(url);
    assert.equal(
      pathname,
      '/qunng/guild/gotrpc/auth/trpc.group_pro.member_search_interface.Handler/HandleProcess6',
    );
    const body = JSON.parse(String(request.body));
    assert.deepEqual(body, {
      guild_id: guildId,
      keyword: '冷',
      source_id: 1,
      pos: 0,
      num: 20,
      fill_option: { avatar: true },
    });
    return Response.json({
      retcode: 0,
      data: {
        rpt_member_list: [
          { tinyid: '3', nickname: '冷语枫', role: 1, user_type: 1 },
          { tinyid: '3', nickname: '重复' },
          { tinyid: '4', nickname: '' },
        ],
      },
    });
  });

  assert.deepEqual(await searchGuildMembers(credential, guildId, ' 冷 '), [
    {
      tinyId: '3',
      name: '冷语枫',
      avatarUrl: '',
      role: 1,
      type: 1,
    },
  ]);
});

test('空关键词不请求成员搜索', async (t) => {
  const spy = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ retcode: 0, data: {} }),
  );
  assert.deepEqual(await searchGuildMembers(credential, guildId, '   '), []);
  assert.equal(spy.mock.callCount(), 0);
});
