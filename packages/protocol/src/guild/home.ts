import { WebRequestError } from '../web/http';
import { type GuildWebCredential, requestGuildHome } from './http';
import { parseNuxtSsrHtml } from './nuxt-ssr';
import { isRecord } from './records';

export interface GuildMembership extends Record<string, unknown> {
  guildId: string;
  guildName: string;
}

function isMembership(value: unknown): value is GuildMembership {
  return (
    isRecord(value) && typeof value.guildId === 'string' && typeof value.guildName === 'string'
  );
}

/** 从频道首页提取 SSR 已加载的「我的频道」列表。 */
export function parseMyGuilds(html: string): GuildMembership[] {
  const pinia = parseNuxtSsrHtml(html)?.pinia;
  const store = isRecord(pinia) ? pinia.myGuildStore : undefined;
  if (!isRecord(store) || store.myGuildListHadInit !== true) {
    throw new WebRequestError('decode', 'QQ 频道首页未提供已加载的「我的频道」列表');
  }
  const list = store.myGuildList;
  if (!Array.isArray(list) || !list.every(isMembership)) {
    throw new WebRequestError('decode', 'QQ 频道首页的「我的频道」列表格式无效');
  }
  return list;
}

export async function getMyGuilds(
  credential: GuildWebCredential,
  signal?: AbortSignal,
): Promise<GuildMembership[]> {
  return parseMyGuilds(await requestGuildHome(credential, signal));
}
