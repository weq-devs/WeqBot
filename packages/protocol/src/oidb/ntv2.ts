/**
 * Shared NTV2 rich-media helpers — the four voice/video URL fetchers
 * (group/private × ptt/video) build the same request shape and parse the same
 * response triple (`domain + urlPath + rKeyParam` → composed https URL).
 */

import { normalizeMediaNode, type MediaIndexNode } from './media-schemas';
import { ensureRetCodeZero } from './shared';
import { ROUTING_HEAD } from '../msg/send-schemas';
import { encode } from '../protobuf';

/**
 * 构造 NTV2 下载请求的 `scene.c2c`（`C2CUserInfo`）对象。
 *
 * 核验（QQNT macOS 7.0.5 `rich_media_ntv2_url_fetch_op.cc` `SetC2CUserInfo` +
 * `rich_media_ntv2_url_fetch_codec.cc`）：NTV2 上传（cmd 100）与下载（cmd 200）
 * 共用同一套 `C2CUserInfo`，群临时会话下载同样需要在 tag 3（`routingHead`）
 * 携带序列化后的 `RoutingHead{ grpTmp: { groupUin, toUid } }`。
 */
export function buildNtv2C2cUserInfo(params: {
  targetUid: string;
  /** 群临时会话来源群号；与普通好友私聊区分，传入时自动编码 `grpTmp` 路由头。 */
  tempGroupId?: number;
  /** 群临时会话对端 uid（写入 `RoutingHead.grpTmp.toUid`）；缺省回退 `targetUid`。 */
  peerUid?: string;
  /** 显式传入的序列化 `RoutingHead` 字节；若非空则优先于 `tempGroupId`。 */
  c2cRoutingHead?: Uint8Array;
}): Record<string, unknown> {
  const base: Record<string, unknown> = { accountType: 2, targetUid: params.targetUid };
  if (params.c2cRoutingHead && params.c2cRoutingHead.length > 0) {
    base.routingHead = params.c2cRoutingHead;
    return base;
  }
  if (params.tempGroupId !== undefined) {
    if (!Number.isSafeInteger(params.tempGroupId) || params.tempGroupId <= 0) {
      throw new Error(
        `群临时会话 NTV2 下载需要合法的 tempGroupId，收到 ${String(params.tempGroupId)}`,
      );
    }
    const toUid = params.peerUid?.trim() || params.targetUid.trim();
    if (!toUid) {
      throw new Error('群临时会话 NTV2 下载缺少对端 uid（peerUid / selfUid）');
    }
    base.routingHead = encode(ROUTING_HEAD, {
      grpTmp: { groupUin: params.tempGroupId, toUid },
    });
  }
  return base;
}

/** Build an `NTV2RichMediaReq` object for a download. `scene` carries the
 *  request/business/scene type + the group/c2c discriminator. */
export function buildNtv2DownloadReq(
  requestId: number,
  scene: Record<string, unknown>,
  node: MediaIndexNode,
): Record<string, unknown> {
  const videoExt = node.videoExt;
  return {
    reqHead: {
      common: { requestId, command: 200 },
      scene,
      client: { agentType: 2 },
    },
    download: {
      node: normalizeMediaNode(node, !!videoExt),
      download: {
        video: videoExt
          ? {
              busiType: 0,
              subBusiType: 0,
              field5: 0,
              videoMeta: {
                businessType: 100,
                channelParams: videoExt.channelParams ?? '',
                videoFlag45421: videoExt.videoFlag45421 ?? '',
                videoFlag45863: videoExt.videoFlag45863 ?? 0,
              },
            }
          : {},
        ...(videoExt ? { extra: { field1: 0 } } : {}),
      },
      ...(videoExt ? { field3: 0 } : {}),
    },
  };
}

/** Compose the final download URL from a decoded `NTV2RichMediaResp`. */
export function parseNtv2DownloadUrl(body: Record<string, unknown>): string {
  const respHead = (body.respHead ?? {}) as Record<string, unknown>;
  ensureRetCodeZero('ntv2 download', respHead.retCode, respHead.message);

  const download = (body.download ?? {}) as Record<string, unknown>;
  const info = (download.info ?? {}) as Record<string, unknown>;
  const domain = typeof info.domain === 'string' ? info.domain : '';
  const path = typeof info.urlPath === 'string' ? info.urlPath : '';
  const rKeyParam = typeof download.rKeyParam === 'string' ? download.rKeyParam : '';
  if (!domain || !path) throw new Error('ntv2 download response invalid');
  return `https://${domain}${path}${rKeyParam}`;
}
