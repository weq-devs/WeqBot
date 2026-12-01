import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GuildRpcError,
  getGuildDynamicPage,
  getGuildRecommendations,
  parseMyGuilds,
  parseNuxtSsrHtml,
  searchGuildGlobal,
} from '@weqbot/protocol/guild';

const credential = { uin: '10001', pskey: 'fixture' };
const guild = { guildId: '9007199254740993', guildName: '频道样本' };

test('从 Nuxt HTML 恢复共享引用、空 Ref 和我的频道', () => {
  const payload = [
    ['ShallowReactive', 1],
    { data: 2, pinia: 3 },
    { same: 5, flag: 9, seen: 11 },
    ['Reactive', 4],
    { myGuildStore: 5 },
    { myGuildListHadInit: 6, myGuildList: 7 },
    true,
    [8],
    { guildId: 12, guildName: 13 },
    ['EmptyRef', 10],
    'false',
    ['Set', 8],
    guild.guildId,
    guild.guildName,
  ];
  const html = `
    <!-- <script type="application/json" id="__NUXT_DATA__">dummy</script> -->
    <script type="application/ld+json">{"other":"data"}</script>
    <script data-nuxt-data="nuxt-app" type="application/json" id="__NUXT_DATA__">${JSON.stringify(payload)}</script>
  `;
  const decoded = parseNuxtSsrHtml(html, { appId: 'nuxt-app' });
  const data = decoded?.data as { same: unknown; flag: boolean; seen: Set<unknown> };
  const pinia = decoded?.pinia as { myGuildStore: { myGuildList: unknown[] } };
  assert.equal(data.same, pinia.myGuildStore);
  assert.equal(data.flag, false);
  assert.ok(data.seen.has(pinia.myGuildStore.myGuildList[0]));
  assert.deepEqual(parseMyGuilds(html), [guild]);
  assert.equal(parseNuxtSsrHtml(html, { appId: 'other' }), null);
  assert.throws(() => parseMyGuilds('<body>未登录</body>'), /未提供已加载/);
});

test('热门同一会话可以翻页，已结束的一页仍会返回帖子', async (t) => {
  const outbound: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    outbound.push(JSON.parse(String(init.body)));
    const isEnd = outbound.length === 2;
    return Response.json({
      retcode: 0,
      data: {
        is_end: isEnd,
        session_id: 'same-session',
        recommend_list: [{ item_type: 1, feed: { id: String(outbound.length) } }],
      },
    });
  });
  const first = await getGuildDynamicPage(credential, 'hot');
  assert.ok(first.next);
  await assert.rejects(getGuildDynamicPage(credential, 'latest', first.next), /标签不匹配/);
  const last = await getGuildDynamicPage(credential, 'hot', first.next);
  assert.equal(last.items[0]?.feed?.id, '2');
  assert.equal(last.next, null);
  assert.deepEqual(
    outbound.map((body) => [body.tabType, body.sessionId, body.refreshNum]),
    [
      [1, '', 0],
      [1, 'same-session', 1],
    ],
  );
});

test('搜索展开结果布局并回传上一页会话，保留业务错误码', async (t) => {
  const outbound: Record<string, unknown>[] = [];
  const layout = { template_id: 5, data: { title: '帖子样本' } };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(new URL(url).pathname, /GuildSearchAggregation\/Search$/);
    assert.equal(
      new Headers(init.headers).get('cookie'),
      'p_uin=o10001; p_skey=fixture; uin=10001',
    );
    outbound.push(JSON.parse(String(init.body)));
    if (outbound.length === 3) {
      return Response.json({ retcode: 1, error: { code: 123, message: '业务失败' } });
    }
    return Response.json({
      retcode: 0,
      data: {
        is_end: outbound.length === 2 ? 1 : 0,
        session_info: 'search-session',
        extension: 'search-extension',
        tab_content_result: {
          result_items: [
            { layout_content: Buffer.from(JSON.stringify(layout)).toString('base64') },
          ],
        },
      },
    });
  });
  const first = await searchGuildGlobal(credential, '帖子');
  assert.deepEqual(first.items[0]?.layout, layout);
  assert.ok(first.next);
  const last = await searchGuildGlobal(credential, '帖子', first.next);
  assert.equal(last.next, null);
  assert.deepEqual(
    outbound.map((body) => [body.session_info, body.extension]),
    [
      [undefined, ''],
      ['search-session', 'search-extension'],
    ],
  );
  await assert.rejects(
    searchGuildGlobal(credential, '帖子'),
    (error: unknown) => error instanceof GuildRpcError && error.code === 123 && error.retcode === 1,
  );
});

test('发现频道按批请求，允许无服务端游标的响应', async (t) => {
  const outbound: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    outbound.push(JSON.parse(String(init.body)));
    return Response.json({
      retcode: 0,
      data: {
        cookies: null,
        session_id: 'unused',
        recommend_list:
          outbound.length === 1
            ? [{ item_type: 6, content_recommend_guild: { guild_id: guild.guildId } }]
            : [],
      },
    });
  });
  const first = await getGuildRecommendations(credential);
  assert.ok(first.next);
  assert.equal(first.items[0]?.content_recommend_guild?.guild_id, guild.guildId);
  assert.equal((await getGuildRecommendations(credential, first.next)).next, null);
  assert.deepEqual(
    outbound.map((body) => [body.cookies, body.session_id, body.refresh_num]),
    [
      ['', '', 0],
      ['', '', 0],
    ],
  );
});
