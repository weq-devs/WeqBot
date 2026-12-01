import { WebRequestError } from '../web/http';
import { type GuildWebCredential, requestGuildRpc } from './http';
import { isRecord, readGuildItems } from './records';

export interface GuildSearchCursor {
  readonly keyword: string;
  readonly sessionInfo: string;
  readonly extension: string;
}

export interface GuildSearchItem extends Record<string, unknown> {
  /** 解码后的布局对象。原始 layout_content 也随结果保留。 */
  layout: Record<string, unknown> | null;
}

function decodeLayoutContent(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const text = Buffer.from(value, 'base64').toString('utf8');
    const data: unknown = JSON.parse(text.replace(/\\&/g, '&'));
    return isRecord(data) ? data : null;
  } catch {
    return null;
  }
}

/** 频道全局搜索「全部」的一页，续页使用上一页原样返回的会话信息。 */
export async function searchGuildGlobal(
  credential: GuildWebCredential,
  keyword: string,
  cursor?: GuildSearchCursor,
  signal?: AbortSignal,
): Promise<{ items: GuildSearchItem[]; next: GuildSearchCursor | null }> {
  const query = keyword.trim();
  if (!query) throw new TypeError('QQ 频道搜索关键词不能为空');
  if (cursor && cursor.keyword !== query) throw new TypeError('QQ 频道搜索游标与关键词不匹配');
  const data = await requestGuildRpc(
    credential,
    'guild_search_aggregation.GuildSearchAggregation/Search',
    {
      referer: `/g/search?${new URLSearchParams({ keyword: query })}`,
      body: {
        key_word: query,
        tab: { tab_name: '全部', tab_mask: '1' },
        ...(cursor ? { session_info: cursor.sessionInfo } : {}),
        device_info: { platform: 5, night_mode_status: true },
        channel_condition_filter: null,
        result_serialize: 1,
        extension: cursor?.extension ?? '',
      },
      oidb: { uint32_command: '0x9610', uint32_service_type: 1 },
      bareUin: true,
      signal,
    },
  );
  const result = isRecord(data.tab_content_result)
    ? data.tab_content_result.result_items
    : undefined;
  const items = readGuildItems(result, 'result_items').map((item) => ({
    ...item,
    layout: decodeLayoutContent(item.layout_content),
  }));
  if (data.is_end === 1) return { items, next: null };
  if (typeof data.session_info !== 'string' || data.session_info === '') {
    throw new WebRequestError('decode', 'QQ 频道搜索缺少续页 session_info');
  }
  return {
    items,
    next: {
      keyword: query,
      sessionInfo: data.session_info,
      extension: typeof data.extension === 'string' ? data.extension : '',
    },
  };
}
