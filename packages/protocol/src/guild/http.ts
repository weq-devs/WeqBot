import { computeBkn } from '../web/credential';
import { WebRequestError, webRequestJson, webRequestText } from '../web/http';
import { isRecord } from './records';

export const GUILD_WEB_ORIGIN = 'https://pd.qq.com';
const RPC_PREFIX = '/qunng/guild/gotrpc/auth/trpc.';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

/** 当前账号已经持有的 pd.qq.com 票据，可直接传入 WebCredential。 */
export interface GuildWebCredential {
  uin: string;
  pskey: string;
}

export class GuildRpcError extends Error {
  constructor(
    readonly method: string,
    readonly retcode: number,
    readonly code: number | undefined,
    message: string,
  ) {
    super(`QQ 频道 ${method} 返回 ${code || retcode}${message ? `（${message}）` : ''}`);
    this.name = 'GuildRpcError';
  }
}

function guildCookie(credential: GuildWebCredential, bareUin = false): string {
  const { uin, pskey } = credential;
  if (!/^\d+$/.test(uin) || !pskey || /[\s;,]/.test(pskey)) {
    throw new TypeError('QQ 频道需要有效的 QQ 号和 pd.qq.com p_skey');
  }
  return `p_uin=o${uin}; p_skey=${pskey}; uin=${bareUin ? '' : 'o'}${uin}`;
}

export function requestGuildHome(
  credential: GuildWebCredential,
  signal?: AbortSignal,
): Promise<string> {
  return webRequestText(`${GUILD_WEB_ORIGIN}/`, {
    cookie: guildCookie(credential),
    redirect: 'error',
    headers: { Accept: 'text/html', 'User-Agent': USER_AGENT },
    ...(signal ? { signal } : {}),
  });
}

interface GuildRpcOptions {
  body: Record<string, unknown> | string;
  namespace?: 'group_pro' | 'qchannel';
  queryFlag?: string;
  referer?: string;
  oidb?: Record<string, number | string>;
  signature?: string;
  bareUin?: boolean;
  allowEmptyData?: boolean;
  signal?: AbortSignal | undefined;
}

/** 网页用纯数字定位内部频道 ID，其余取值作为频道短号。 */
export function guildPageTarget(guild: string) {
  if (!guild.trim()) throw new TypeError('QQ 频道短号或 ID 不能为空');
  const guildId = /^\d+$/.test(guild) ? guild : undefined;
  return {
    guildId,
    selector: guildId ? { guild_id: guildId } : { guild_number: guild },
    referer: `/g/${encodeURIComponent(guild)}`,
  };
}

export async function requestGuildRpc(
  credential: GuildWebCredential,
  method: string,
  options: GuildRpcOptions,
): Promise<Record<string, unknown>> {
  const namespace = options.namespace ?? 'group_pro';
  const response = await requestGuildWebPost(credential, `${RPC_PREFIX}${namespace}.${method}`, {
    queryFlag: options.queryFlag,
    referer: options.referer,
    bareUin: options.bareUin,
    signal: options.signal,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'x-qq-client-appid': '537246381',
      ...(options.oidb ? { 'x-oidb': JSON.stringify(options.oidb) } : {}),
      ...(options.signature ? { 'x-turing-signature': options.signature } : {}),
    },
    body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body),
  });
  if (!isRecord(response) || typeof response.retcode !== 'number') {
    throw new WebRequestError('decode', `QQ 频道 ${method} 缺少有效的响应状态`);
  }
  if (response.retcode !== 0) {
    const error = isRecord(response.error) ? response.error : undefined;
    const code = typeof error?.code === 'number' ? error.code : undefined;
    const message = error?.message || response.message;
    throw new GuildRpcError(
      method,
      response.retcode,
      code,
      typeof message === 'string' ? message : '',
    );
  }
  if (options.allowEmptyData && response.data == null) return {};
  if (!isRecord(response.data)) {
    throw new WebRequestError('decode', `QQ 频道 ${method} 缺少响应数据`);
  }
  return response.data;
}

/** pd.qq.com 同源 POST，供 JSON RPC 和富媒体代理共用。 */
export function requestGuildWebPost(
  credential: GuildWebCredential,
  path: string,
  options: {
    body: string | Uint8Array;
    headers: Record<string, string>;
    queryFlag?: string | undefined;
    params?: Record<string, string>;
    referer?: string | undefined;
    bareUin?: boolean | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number;
  },
): Promise<unknown> {
  const cookie = guildCookie(credential, options.bareUin);
  const flag = options.queryFlag ? `${encodeURIComponent(options.queryFlag)}&` : '';
  const query = new URLSearchParams({
    bkn: String(computeBkn(credential.pskey)),
    ...options.params,
  });
  const url = `${GUILD_WEB_ORIGIN}${path}?${flag}${query}`;
  return webRequestJson<unknown>(url, {
    method: 'POST',
    cookie,
    redirect: 'error',
    headers: {
      Origin: GUILD_WEB_ORIGIN,
      Referer: GUILD_WEB_ORIGIN + (options.referer ?? '/'),
      'User-Agent': USER_AGENT,
      ...options.headers,
    },
    body: options.body,
    timeoutMs: options.timeoutMs,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}
