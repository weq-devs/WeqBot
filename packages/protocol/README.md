# @weqbot/protocol

## 推荐红包封面

`@weqbot/protocol` 导出 `GetRecommendedRedPackSkins.invoke(native, sessionId)`，
通过当前 SSO 会话查询封面列表，返回 `{ traceId, skins, ttl }`。
`skins` 复用 `RedPackSkinInfo`，保留服务端顺序和全部状态，包含名称、图片及跳转链接。
可通过第三个参数 `{ traceId }` 指定请求追踪串。

接口使用 `trpc.qpay.red_pack_skin.Skin.SsoGetSkinInfo`，省略请求 `skin_id`，
将响应字段 4 按重复条目解析。列表可能包含下架和付费封面，
“推荐”为本地命名，服务端的筛选及排序规则尚未确认。
单个封面详情继续使用 `GetRedPackSkin.invoke(native, sessionId, { skinId })`。

## QQ 频道

`@weqbot/protocol/guild` 是 QQ 频道协议的入口，实现放在 [`src/guild`](src/guild)，与
`src/qzone` 同级。QQ 频道的 Web RPC 共用已有 HTTP 传输和 `computeBkn`。

| 入口 | 数据及续页 |
| --- | --- |
| `parseNuxtSsrHtml(html)` | 从 HTML 的内嵌 Nuxt JSON 恢复引用、容器和常见 Vue 包裹值。可指定应用 ID 和自定义 reviver。 |
| `getMyGuilds(credential)` | 从首页 SSR 读取当前账号的「我的频道」。有 HTML 时可直接调用 `parseMyGuilds(html)`。 |
| `getGuildDynamicPage(credential, tab, cursor?)` | `hot` 为热门，`latest` 为最新。每种标签有独立的会话和页序。 |
| `getGuildRecommendations(credential, cursor?)` | 按网页的方式成批加载「发现频道」。服务端可能重复推荐同一个频道。 |
| `searchGuildGlobal(credential, keyword, cursor?)` | 全局搜索的「全部」标签。每条结果保留原始字段，并提供解码后的 `layout` 对象。 |
| `getGuildInfo(credential, guild)` | 按频道短号或内部 ID 获取资料、子频道与分类。频道 ID 和子频道 ID 都是字符串。 |
| `getGuildTopFeeds(credential, guild)` | 获取频道首页置顶项，结果包含 `feed_id` 和服务端原始字段。 |
| `getGuildFeedPage(credential, guild, options?)` | 获取频道首页帖子。设置 `options.channelId` 后读取对应的论坛子频道。 |
| `getGuildPostDetail(credential, post)` | 获取帖子内容和登录用户在详情页的状态。 |
| `getGuildCurrentUserInfo(credential, guildId)` | 获取当前账号在频道中的资料，包括 tinyId、昵称和频道内名称。 |
| `getGuildPostCommentPage(credential, post, cursor?)` | 获取顶层评论。每条评论带有首批 `replies` 和可用的 `nextReplyPage`。 |
| `getGuildPostReplyPage(credential, post, cursor)` | 续取指定评论的楼中楼回复。首次使用该评论的 `nextReplyPage`，之后使用上一页的 `next`。 |
| `uploadGuildImage(credential, guild, bytes, signal?)` | 分片上传图片。将返回的图片引用传给发帖、评论或回复入口。 |
| `publishGuildPost(credential, draft, options)` | 发帖，支持 AI 声明。省略 `channelId` 时读取该频道的默认发帖子频道。 |
| `createGuildPostComment(credential, detail, content, options)` | 发顶层评论。传入 `getGuildPostDetail` 返回的帖子详情和当前用户资料。 |
| `createGuildPostReply(credential, detail, draft, options)` | 发楼中楼回复。传入顶层 `comment`，回复楼中楼时再传 `targetReply`。 |
| `setGuildPostLiked(credential, post, liked)` | 点赞或取消点赞。 |
| `getGuildPostShareUrl(credential, post)` | 获取帖子分享短链。 |

首屏省略游标。续页传入上一页的 `next`，它为 `null` 时结束。发现频道没有已验证的固定页码或完整遍历语义。
调用方提供已有的 `{ uin, pskey }`，其中 `pskey` 对应 `pd.qq.com`。服务端错误交回调用方处理，票据可持续复用至明确失效。

频道首页默认按 `hot` 排序，论坛子频道默认按 `published` 排序。两者都支持 `published`（新发表）和 `replied`（新回复）。
使用 `getGuildFeedPage` 续页时保持频道、子频道和排序一致，并在 `options.cursor` 传入上一页的 `next`。
接口按帖子 `id` 过滤当前页内部及与上一页重叠的条目，终页也可能有帖子。

帖子详情、评论与回复可以共用 `{ guildId, feedId }`。`guildId` 使用字符串形式的内部 ID，`feedId` 可取自帖子列表的 `id`。
已知时可以补充 `channelId`、`authorTinyId` 和 `createTime`。评论与回复的续页游标包含服务端原始字符串，适用于同一篇帖子。
`next` 或 `nextReplyPage` 为 `null` 时表示该列表已结束。

发帖、评论和回复共用有序的 `contents`，可混合 `{ type: 'text', text }`、
`{ type: 'mention', tinyId, nickname }` 与 `{ type: 'face', id }`。表情 `id` 是字符串形式的
QQ 系统表情 QSid，例如 `'2'` 对应 `/色`。图片通过 `images` 传入，评论或回复沿用网页的一张图限制。
发帖时传入当前账号在频道里的 `authorTinyId`，可由 `getGuildCurrentUserInfo` 获取。

QQ 发帖、评论和回复要求有效的 `x-turing-signature`。调用方在 `options.sign({ method, body, signal })`
使用当前 QQ 会话的签名能力并返回请求头值。协议包发送传给签名回调的同一份 JSON 正文。
这三个入口返回服务端的 `data` 对象。

## 历史迁移记录

QQ 协议层：wire 字节 ↔ 业务对象。**本目录是 `WeQ/packages/protocol/src` 的逐字副本**，
只允许下表列出的偏离。

## 与上游的偏离（全部）

| 文件               | 改动                                                                                                                 | 为什么                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/transport.ts` | `NtHelperBinding` → `NativePort`；`pid: number` → `SessionId`；`Buffer` → `Uint8Array`；红包签名出口改为可选结构类型 | 宿主注入结构类型，不 import `@weq/native`；会话身份由 native 分配的 `SessionId` 持有，pid 只留在进程层 |
| `src/index.ts`     | 末尾新增 3 行：re-export `./client`                                                                                  | 本地便利门面的出口                                                                                     |
| `src/client.ts`    | **新增文件**                                                                                                         | `createProtocolClient`：绑定 `(native, target)` 的闭包，不含协议知识                                   |

除此之外**一个字都不要改**，包括注释里的错别字、`_` 前缀的死常量、格式。

## 为什么这么严

这份副本唯一的维护手段是 `diff -r`。任何本地风格改动都会混进 diff，让「上游到底改了什么」
变成人工考古。同理 `tsconfig.json` 不做额外严格化（见文件内注释）。

```bash
diff -r ../WeQ/packages/protocol/src packages/protocol/src
```

预期输出：`client.ts` 只在本地存在，`index.ts` / `transport.ts` 有差异，其余全静默。

## 同步上游

1. 在 WeQ 侧拿到目标 commit（版本锚见 `TODO.md` §10）。
2. `rsync -a --delete ../WeQ/packages/protocol/src/ packages/protocol/src/`
3. 重新套用上表三处改动（`git diff` 会比 `diff -r` 更早发现上游恰好也改了 `transport.ts`）。
4. `pnpm verify && pnpm lint`。
5. 字节一致性：把本包与被替换前的 WeQ 实现同时加载，对 `encode` / `decode` / `resolveSign`
   跑同一组向量，逐项 hex 相等。P1 当时的夹具是 `/tmp/parity.mjs`，跨仓路径所以不入库。

## 运行时约束

`proto/**` 是纯字节编解码，任意环境可用；`highway/**`、`msg/send.ts`、`msg/decode.ts` 等
用了 `node:crypto` / `node:fs` / `node:net` / `node:zlib` —— **只能在 Node 进程里跑**
（sidecar 或 desktop 主进程），不能进渲染进程。以后若要给 WebView 用，做法是把纯字节
部分单独出一层，而不是把这些文件改写掉。

## 不依赖 `@weq/codec`

那个包是**解数据库**用的（`SqlRow` + schema DSL → 元素 / 域模型），与网线协议是两套模型。
元素词表的唯一来源是 `src/msg/schemas.ts` 的 `ELEM`。

## 许可与来源

本目录的代码来源有三处，授权口径并不相同。**改这一节之前先跟维护者确认**。

| 来源                        | 范围                                                                                                                  | 许可                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `WeQ/packages/protocol/src` | 主体（本目录的逐字副本）                                                                                              | 与主仓库一致：CC BY-NC-SA 4.0                                    |
| SnowLuma                    | 部分 OIDB / web 的 wire schema、字段常量、解码逻辑（`grep -rl SnowLuma src/` 共 82 个文件，其中 17 个文件头写了出处） | **非开源**：SnowLuma Source-Available Non-Commercial License 1.0 |
| 第三方依赖                  | `protobufjs` / `ws` 等                                                                                                | 各自原许可证                                                     |

**SnowLuma 的许可是这里最紧的一环**（`../SnowLuma/SnowLuma/LICENSE`）：

- 允许查看、学习、非商业使用与私有修改；
- 再分发时必须附完整许可文本、保留全部署名；
- **公开发布修改版或衍生版须事先取得著作权人书面许可**；未经授权也不得「基于它开发、
  发布或分发另一个项目」。

维护者（2026-11-15）已就「抄 wire schema / 字段常量 / 解码逻辑」取得授权，因此内部与
非商业自用没有问题。但**对外发版属于公开发布**：发布前需要确认这条口径仍然成立，
或把相关文件改写成独立实现。新增抄自 SnowLuma 的文件，在文件头写明来源路径
（现有做法，见 `src/oidb/group-admin/set-group-admin.ts`）。
