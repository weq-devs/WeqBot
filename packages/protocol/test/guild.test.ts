import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GuildRpcError,
  getGuildCurrentUserInfo,
  getGuildDynamicPage,
  getGuildFeedPage,
  getGuildInfo,
  getGuildPostCommentPage,
  getGuildPostDetail,
  getGuildPostReplyPage,
  getGuildRecommendations,
  getGuildTopFeeds,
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

test('频道短号返回解码后的导航与大整数 ID，并保留子命令错误', async (t) => {
  const channelId = '9007199254740997';
  const channel = {
    uint64_channel_id: channelId,
    bytes_channel_name: Buffer.from('论坛样本').toString('base64'),
    uint32_channel_type: 7,
  };
  let result = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const parsed = new URL(url);
    assert.match(parsed.pathname, /trpc\.group_pro\.cmd0x907e\.Cmd0x907e\/HandleProcess$/);
    assert.match(parsed.search, /^\?guild_fetchGuildInfo&bkn=\d+$/);
    assert.equal(new Headers(init.headers).get('referer'), 'https://pd.qq.com/g/sample');
    const body = JSON.parse(String(init.body));
    assert.equal(body.guild_num, 'sample');
    assert.deepEqual(body.cmd0xf5d_req.rpt_uint64_guild_id, [null]);
    return Response.json({
      retcode: 0,
      data: {
        cmd0xf57_rsp: {
          rpt_rsp_guild_info_list: [
            {
              uint32_result: 0,
              uint64_guild_id: guild.guildId,
              msg_guild_info: {
                bytes_guild_name: Buffer.from(guild.guildName).toString('base64'),
                bytes_guild_number: Buffer.from('sample').toString('base64'),
              },
            },
          ],
        },
        cmd0xf5d_rsp: {
          rpt_msg_guild_info_list: [
            {
              uint32_result: result,
              rpt_msg_channel_list: [channel],
              rpt_msg_category_info: [
                {
                  uint64_category_id: '42',
                  rpt_msg_channel_info: [{ uint64_channel_id: channelId }],
                },
              ],
            },
          ],
        },
      },
    });
  });
  const info = await getGuildInfo(credential, 'sample');
  assert.equal(info.guildId, guild.guildId);
  assert.equal(info.name, guild.guildName);
  assert.deepEqual(info.channels, [{ channelId, name: '论坛样本', type: 7, raw: channel }]);
  assert.deepEqual(info.categories[0]?.channelIds, [channelId]);
  result = 10003;
  await assert.rejects(
    getGuildInfo(credential, 'sample'),
    (error: unknown) => error instanceof GuildRpcError && error.code === result,
  );
});

test('论坛子频道传回原始游标，移除跨页重复并保留数字终止标记所在页', async (t) => {
  const outbound: Record<string, unknown>[] = [];
  const channelId = '1234';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(
      new URL(url).pathname,
      /trpc\.qchannel\.commreader\.ComReader\/GetChannelTimelineFeeds$/,
    );
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-oidb'), '{"uint32_service_type":10}');
    assert.equal(headers.get('cookie'), 'p_uin=o10001; p_skey=fixture; uin=10001');
    outbound.push(JSON.parse(String(init.body)));
    const first = outbound.length === 1;
    return Response.json({
      retcode: 0,
      data: {
        vecFeed: (first ? ['post1', 'post2', 'post2'] : ['post2', 'post3']).map((id) => ({ id })),
        isFinish: first ? 0 : 1,
        feedAttchInfo: first ? 'opaque+token=' : '',
      },
    });
  });
  const first = await getGuildFeedPage(credential, guild.guildId, { channelId });
  assert.ok(first.next);
  assert.deepEqual(
    first.items.map((item) => item.id),
    ['post1', 'post2'],
  );
  await assert.rejects(
    getGuildFeedPage(credential, guild.guildId, { channelId: '1235', cursor: first.next }),
    /游标与频道、子频道或排序不匹配/,
  );
  const last = await getGuildFeedPage(credential, guild.guildId, { channelId, cursor: first.next });
  assert.deepEqual(
    last.items.map((item) => item.id),
    ['post3'],
  );
  assert.equal(last.next, null);
  assert.deepEqual(outbound[0]?.channelSign, { guild_id: guild.guildId, channel_id: channelId });
  assert.deepEqual(
    outbound.map((body) => body.sortOption),
    [1, 1],
  );
  assert.deepEqual(
    outbound.map((body) => body.feedAttchInfo),
    ['', 'opaque+token='],
  );
});

test('频道首页支持热门和新回复，并拒绝停滞的游标', async (t) => {
  const outbound: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(new URL(url).pathname, /trpc\.qchannel\.commreader\.ComReader\/GetGuildFeeds$/);
    assert.equal(new Headers(init.headers).get('x-oidb'), '{"uint32_service_type":13}');
    outbound.push(JSON.parse(String(init.body)));
    return Response.json({
      retcode: 0,
      data: { isFinish: null, feedAttchInfo: 'same', vecFeed: [{ id: 'post1' }] },
    });
  });
  const first = await getGuildFeedPage(credential, 'sample');
  assert.ok(first.next);
  await assert.rejects(
    getGuildFeedPage(credential, 'sample', { cursor: first.next }),
    /缺少有效的续页/,
  );
  await getGuildFeedPage(credential, 'sample', { sort: 'replied' });
  assert.deepEqual(
    outbound.map((body) => [body.guild_number, body.sortOption, body.get_type]),
    [
      ['sample', 0, 1],
      ['sample', 0, 1],
      ['sample', 2, 2],
    ],
  );
});

test('频道置顶保留帖子 ID 和原始字段', async (t) => {
  const top = { feed_id: 'post1', feed_abstract: { title: '置顶样本' } };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(new URL(url).pathname, /trpc\.qchannel\.commreader\.ComReader\/GetTopFeeds$/);
    assert.equal(
      new Headers(init.headers).get('x-oidb'),
      '{"uint32_service_type":5,"uint32_command":"0x10d8"}',
    );
    assert.deepEqual(JSON.parse(String(init.body)), { guild_id: guild.guildId });
    return Response.json({ retcode: 0, data: { top_feeds: [top] } });
  });
  assert.deepEqual(await getGuildTopFeeds(credential, guild.guildId), [top]);
});

test('帖子详情可用最少的 ID 读取，当前资料由服务端识别账号', async (t) => {
  const post = { guildId: guild.guildId, feedId: 'post1' };
  const feed = { id: post.feedId, contents: [{ text: '正文样本' }] };
  const loginUser = { id: '9007199254740999' };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const parsed = new URL(url);
    const body = JSON.parse(String(init.body));
    if (parsed.pathname.endsWith('/GetFeedDetail')) {
      assert.deepEqual(body.channelSign, { guild_id: post.guildId });
      assert.equal(body.feedId, post.feedId);
      assert.equal(body.userId, undefined);
      return Response.json({ retcode: 0, data: { feed, loginUser } });
    }
    assert.match(parsed.pathname, /cmd0xf88\.GetGroupProUserInfo\/HandleProcess$/);
    assert.match(parsed.search, /^\?fetchCurrentGuildUserInfo&bkn=\d+$/);
    assert.equal(body.uint64_guild_id, post.guildId);
    assert.equal(body.uint64_member_tinyid, undefined);
    return Response.json({
      retcode: 0,
      data: {
        msg_user_info: {
          uint64_member_tinyid: loginUser.id,
          bytes_nick_name: Buffer.from('用户样本').toString('base64'),
        },
      },
    });
  });
  const detail = await getGuildPostDetail(credential, post);
  assert.deepEqual(detail.feed, feed);
  assert.deepEqual(detail.loginUser, loginUser);
  const user = await getGuildCurrentUserInfo(credential, post.guildId);
  assert.equal(user.tinyId, loginUser.id);
  assert.equal(user.nickname, '用户样本');
});

test('评论与楼中楼分别回传原始游标，保留终页内容', async (t) => {
  const post = { guildId: guild.guildId, feedId: 'post1' };
  const commentToken = 'pageNum=2&data=%7B%22n%22%3A18446744073709551615%7D';
  const replyTokens = ['reply%2Fone+1', 'reply%2Ftwo+2'];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const method = new URL(url).pathname.split('/').at(-1);
    const body = JSON.parse(String(init.body));
    if (method === 'GetFeedComments') {
      assert.equal(body.replyListNum, 1);
      if (body.attchInfo === '') {
        return Response.json({
          retcode: 0,
          data: {
            vecComment: [
              {
                id: 'comment1',
                vecReply: [{ id: 'reply1' }],
                nextPageReply: true,
                attachInfo: replyTokens[0],
                replyCount: 3,
              },
            ],
            isFinish: null,
            attchInfo: commentToken,
          },
        });
      }
      assert.equal(body.attchInfo, commentToken);
      return Response.json({
        retcode: 0,
        data: { vecComment: [{ id: 'comment2' }], isFinish: 1, attchInfo: commentToken },
      });
    }
    assert.equal(method, 'GetNextPageReplies');
    assert.equal(body.guild_id, post.guildId);
    assert.equal(body.feed_id, post.feedId);
    assert.equal(body.comment_id, 'comment1');
    const first = body.attach_info === replyTokens[0];
    if (!first) assert.equal(body.attach_info, replyTokens[1]);
    return Response.json({
      retcode: 0,
      data: {
        replies: (first ? ['reply1', 'reply2', 'reply2'] : ['reply2', 'reply3']).map((id) => ({
          id,
        })),
        attach_info: replyTokens[1],
        has_more: first,
        total_reply_count: 3,
      },
    });
  });
  const first = await getGuildPostCommentPage(credential, post);
  assert.ok(first.next);
  await assert.rejects(
    getGuildPostCommentPage(credential, { ...post, feedId: 'another' }, first.next),
    /与帖子不匹配/,
  );
  const last = await getGuildPostCommentPage(credential, post, first.next);
  assert.equal(last.items[0]?.id, 'comment2');
  assert.equal(last.items[0]?.nextReplyPage, null);
  assert.equal(last.next, null);

  const comment = first.items[0];
  assert.ok(comment?.nextReplyPage);
  assert.deepEqual(comment.replies, [{ id: 'reply1' }]);
  const replies = await getGuildPostReplyPage(credential, post, comment.nextReplyPage);
  assert.deepEqual(replies.items, [{ id: 'reply2' }]);
  assert.ok(replies.next);
  const finalReplies = await getGuildPostReplyPage(credential, post, replies.next);
  assert.deepEqual(finalReplies.items, [{ id: 'reply3' }]);
  assert.equal(finalReplies.next, null);
});
