import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GuildRpcError,
  type GuildPostBody,
  type GuildWriteSigner,
  createGuildPostComment,
  createGuildPostReply,
  getGuildPostShareUrl,
  publishGuildPost,
  setGuildPostLiked,
  uploadGuildImage,
} from '@weqbot/protocol/guild';

const credential = { uin: '10001', pskey: 'fixture' };
const post = { guildId: '9007199254740993', channelId: '9007199254740995', feedId: 'B_test' };
const authorTinyId = '9007199254740997';
const image = {
  taskId: '1000000000000001',
  url: 'https://example.test/photo',
  width: 120,
  height: 80,
};
const postBody: GuildPostBody = {
  contents: [
    { type: 'text', text: '测试' },
    { type: 'mention', tinyId: authorTinyId, nickname: '测试用户' },
    { type: 'face', id: '2' },
  ],
  images: [image],
};
const contents = [
  { type: 1, text_content: { text: '测试' } },
  {
    type: 2,
    pattern_id: authorTinyId,
    at_content: { type: 1, user: { id: authorTinyId, nick: '测试用户' } },
  },
  { type: 4, pattern_id: '2', emoji_content: { type: '1', id: '2' } },
];

test('富媒体按服务端尺寸传输，首片带 1 MiB 哈希状态，尾片带结束标志', async (t) => {
  const bytes = Buffer.alloc((1 << 20) + 11, 65);
  const sliceSize = 1 << 19;
  const fullUkey = 'fixture-key_012345';
  const hashes = [
    '17d7cfd34bbb67c936dc92aba474dfb1813dd7fe',
    '2c1994b4652dec0d009cb602e4ab7458ddd3f2e1',
  ];
  const calls: number[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const headers = new Headers(request.headers);
    assert.equal(headers.get('cookie'), 'p_uin=o10001; p_skey=fixture; uin=10001');
    assert.match(searchParams.get('bkn') ?? '', /^\d+$/);
    if (pathname.endsWith('/ApplySliceUpload')) {
      assert.deepEqual(JSON.parse(String(request.body)), {
        appid: 1002,
        agent_type: 34,
        business_type: 1,
        size: bytes.length,
        is_origin: true,
        is_try_full_upload: false,
        sha1: hashes[1],
      });
      return Response.json({
        retcode: 0,
        ukey: fullUkey,
        slice_strategy: { slice_size: sliceSize },
      });
    }
    assert.equal(pathname, '/proxy/domain/richmedia.qq.com/UploadSliceData');
    const index = Number(searchParams.get('index'));
    assert.equal(searchParams.get('ukey'), fullUkey.slice(0, 12));
    assert.equal(headers.get('x-richmedia-ukey'), fullUkey);
    assert.equal(headers.get('content-type'), 'application/octet-stream');
    assert.equal(headers.get('x-richmedia-range-start'), String(sliceSize * index));
    assert.equal(
      headers.get('x-richmedia-range-end'),
      String(Math.min(bytes.length, sliceSize * (index + 1) - 1)),
    );
    assert.deepEqual(request.body, bytes.subarray(sliceSize * index, sliceSize * (index + 1)));
    calls.push(index);
    assert.equal(
      headers.get('x-richmedia-cumulatesha1'),
      index === 0 ? JSON.stringify(hashes) : null,
    );
    assert.equal(headers.get('x-richmedia-is-last-slice'), index === 2 ? '1' : null);
    if (index !== 2) return Response.json({ retcode: 0, slice_bitmap: 'gA==' });
    return Response.json({
      retcode: 0,
      slice_bitmap: '/w==',
      extend_info: Buffer.from(
        JSON.stringify({
          img_infos: [
            null,
            { img_url: image.url, img_width: image.width, img_height: image.height },
          ],
        }),
      ).toString('base64'),
    });
  });
  const result = await uploadGuildImage(credential, 'sample-guild', bytes);
  assert.deepEqual(calls, [0, 1, 2]);
  assert.match(result.taskId, /^\d+$/);
  assert.deepEqual(result, { ...image, taskId: result.taskId });
});

test('单片上传需要服务端确认完成，不额外发送结束分片', async (t) => {
  let slices = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    if (new URL(url).pathname.endsWith('/ApplySliceUpload')) {
      return Response.json({ ukey: 'fixture-key_012345', slice_strategy: { slice_size: 1024 } });
    }
    slices += 1;
    assert.equal(new Headers(request.headers).get('x-richmedia-is-last-slice'), null);
    return Response.json({ retcode: 0, slice_bitmap: 'gA==' });
  });
  await assert.rejects(
    uploadGuildImage(credential, post.guildId, Uint8Array.of(1)),
    /未返回完成状态/,
  );
  assert.equal(slices, 1);
});

test('中间分片被拒绝时保留业务错误并取消其他在途分片', async (t) => {
  const slices: number[] = [];
  let siblingSignal: AbortSignal | null | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/ApplySliceUpload')) {
      return Response.json({
        retcode: 0,
        ukey: 'fixture-key_012345',
        slice_strategy: { slice_size: 2 },
      });
    }
    const index = Number(searchParams.get('index'));
    slices.push(index);
    if (index === 1) return Response.json({ retcode: 123, message: '样本分片失败' });
    if (index === 2) {
      siblingSignal = request.signal;
      return new Promise<Response>((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
          once: true,
        });
      });
    }
    return Response.json({ retcode: 0, slice_bitmap: 'gA==' });
  });
  await assert.rejects(
    uploadGuildImage(credential, post.guildId, Buffer.alloc(8)),
    (error) => error instanceof GuildRpcError && error.retcode === 123,
  );
  assert.deepEqual(slices, [0, 1, 2]);
  assert.equal(siblingSignal?.aborted, true);
});

test('发帖采用默认论坛子频道，并发送签过名的原始正文', async (t) => {
  let signedBody: string | undefined;
  const sign: GuildWriteSigner = ({ method, body }) => {
    assert.equal(method, 'trpc.qchannel.commwriter.ComWriter/PublishFeed');
    signedBody = body;
    return 'signature-fixture';
  };
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    if (new URL(url).searchParams.has('guild_fetchGuildInfo')) {
      return Response.json({
        retcode: 0,
        data: {
          cmd0xf57_rsp: {
            rpt_rsp_guild_info_list: [{ uint64_guild_id: post.guildId, msg_guild_info: {} }],
          },
          cmd0xf5d_rsp: {
            rpt_msg_guild_info_list: [
              {
                rpt_msg_channel_list: [
                  {
                    uint64_channel_id: post.channelId,
                    uint32_channel_type: 7,
                    uint32_hidden_post_channel: 1,
                  },
                ],
              },
            ],
          },
        },
      });
    }
    assert.match(new URL(url).pathname, /\/PublishFeed$/);
    const headers = new Headers(request.headers);
    assert.equal(headers.get('x-turing-signature'), 'signature-fixture');
    assert.equal(headers.get('x-oidb'), '{"uint32_service_type":10}');
    assert.equal(request.body, signedBody);
    const { feed, jsonFeed, client_content } = JSON.parse(String(request.body));
    assert.deepEqual(JSON.parse(jsonFeed), feed);
    assert.deepEqual(feed.channelInfo.sign, { guild_id: post.guildId, channel_id: post.channelId });
    assert.deepEqual(feed.contents.contents, contents);
    assert.equal(feed.feed_risk_info.declaration_type, 1);
    assert.deepEqual(feed.images, [
      {
        task_id: image.taskId,
        width: image.width,
        height: image.height,
        picUrl: image.url,
        picId: image.taskId,
        display_index: 0,
      },
    ]);
    assert.deepEqual(client_content.clientImageContents, [
      { task_id: image.taskId, url: image.url },
    ]);
    return Response.json({ retcode: 0, data: { id: post.feedId } });
  });
  assert.deepEqual(
    await publishGuildPost(
      credential,
      {
        ...postBody,
        guildId: post.guildId,
        authorTinyId,
        aiDeclaration: true,
      },
      { sign },
    ),
    { id: post.feedId },
  );
});

test('评论和回复共用文字、提及、QQ 表情和图片结构，回复保留目标 ID', async (t) => {
  const feed = {
    id: post.feedId,
    poster: { id: authorTinyId },
    channelInfo: { sign: { guild_id: post.guildId, channel_id: post.channelId } },
    createTime: '1700000000',
  };
  const loginUser = { id: '9007199254740999', nick: '登录用户' };
  const detail = { feed, loginUser, raw: {} };
  const targetReply = { id: 'r_test', postUser: { id: authorTinyId } };
  const comment = {
    id: 'c_test',
    replies: [targetReply],
    nextReplyPage: null,
    replyCount: 1,
    raw: { id: 'c_test', postUser: { id: '9007199254740991' } },
  };
  const requests: string[] = [];
  let signedBody: string | undefined;
  const sign: GuildWriteSigner = ({ body }) => {
    signedBody = body;
    return 'signature-fixture';
  };
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    const rpc = new URL(url).pathname.split('/').at(-1);
    assert.ok(rpc);
    requests.push(rpc);
    assert.equal(request.body, signedBody);
    assert.equal(new Headers(request.headers).get('x-oidb'), '{"uint32_service_type":8}');
    const payload = JSON.parse(String(request.body));
    assert.deepEqual(payload.feed, feed);
    assert.deepEqual(JSON.parse(payload.jsonComment ?? payload.jsonReply), {
      contents,
      images: [{ picUrl: image.url }],
    });
    if (rpc === 'DoComment') {
      assert.equal(payload.commentType, 1);
      assert.deepEqual(payload.comment.postUser, loginUser);
    } else {
      assert.equal(payload.replyType, 1);
      assert.deepEqual(payload.comment, comment.raw);
      assert.deepEqual(payload.reply, {
        targetReplyID: targetReply.id,
        targetUser: targetReply.postUser,
        postUser: loginUser,
      });
    }
    return Response.json({ retcode: 0, data: {} });
  });
  await createGuildPostComment(credential, detail, postBody, { sign });
  await createGuildPostReply(credential, detail, { ...postBody, comment, targetReply }, { sign });
  await assert.rejects(
    createGuildPostComment(credential, detail, postBody, { sign: () => '' }),
    /x-turing-signature/,
  );
  assert.deepEqual(requests, ['DoComment', 'DoReply']);
});

test('帖子点赞、取消点赞和短链分别使用已知动作和 Protobuf 参数', async (t) => {
  const actions: number[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    const { pathname } = new URL(url);
    const payload = JSON.parse(String(request.body));
    if (pathname.endsWith('/DoFeedPrefer5')) {
      assert.equal(payload.feed_id, 'B_test');
      actions.push(payload.action);
      return Response.json({ retcode: 0, data: null });
    }
    assert.match(pathname, /\/GetShareURL10$/);
    assert.deepEqual(payload.businessParam, { businessType: 2, businessParam: 'CgZCX3Rlc3Q=' });
    assert.equal(payload.isShortLink, true);
    return Response.json({ retcode: 0, data: { short_url: 'https://example.test/post' } });
  });
  await setGuildPostLiked(credential, post, true);
  await setGuildPostLiked(credential, post, false);
  assert.deepEqual(actions, [1, 3]);
  assert.equal(await getGuildPostShareUrl(credential, post), 'https://example.test/post');
});
