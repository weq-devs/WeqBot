/**
 * WeqBot's Web credentials are scoped deliberately.
 *
 * The account-wide `skey` is acquired once when this provider is created by an
 * OIDB `0x102a_1` ClientKey followed by one QZone Web jump. The jump's complete
 * CookieJar belongs only to `qzone.qq.com`. Its `p_skey` is discarded for
 * authentication and replaced with the QZone `p_skey` returned by OIDB
 * `0x102a_0`.
 *
 * Every domain's `p_skey` is fetched directly with OIDB `0x102a_0`. No domain
 * request starts a Web jump, and failure does not switch to another route.
 */

import { FetchClientKey } from '../oidb/misc/fetch-client-key';
import { FetchPskeyOidb } from '../oidb/misc/fetch-pskey';
import type { OidbNative } from '../transport';
import type { WebCredential, WebCredentialSource } from './credential';

const QZONE_DOMAIN = 'qzone.qq.com';
const DEFAULT_LANDING = 'https://h5.qzone.qq.com/qqnt/qzoneinpcqq/friend?refresh=0';
const JUMP_ENDPOINT = 'https://ssl.ptlogin2.qq.com/jump';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

export interface OidbWebCredentialOptions {
  native: OidbNative;
  /** Protocol session handle. */
  sessionId: number;
  /** Decimal QQ number. */
  uin: string;
  /** Tests may replace the global fetch implementation. */
  fetchImpl?: typeof fetch;
}

function cookiePairs(setCookie: readonly string[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const line of setCookie) {
    const first = line.split(';', 1)[0] ?? '';
    const index = first.indexOf('=');
    if (index <= 0) continue;
    const name = first.slice(0, index).trim();
    const value = first.slice(index + 1).trim();
    if (name) pairs.push([name, value]);
  }
  return pairs;
}

function setCookieHeaders(response: Response): string[] {
  const withGetSetCookie = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const all = withGetSetCookie.getSetCookie?.();
  if (all && all.length > 0) return all;
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

async function collectQzoneCookieJar(
  clientKey: string,
  keyIndex: string,
  uin: string,
  fetchImpl: typeof fetch,
): Promise<Map<string, string>> {
  const params = new URLSearchParams({
    ptlang: '1033',
    clientuin: uin,
    clientkey: clientKey,
    u1: DEFAULT_LANDING,
    keyindex: keyIndex,
  });
  const jar = new Map<string, string>();
  let current = `${JUMP_ENDPOINT}?${params.toString()}`;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(current, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        ...(jar.size > 0
          ? { Cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') }
          : {}),
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    for (const [name, value] of cookiePairs(setCookieHeaders(response))) jar.set(name, value);

    const location = response.headers.get('location');
    if (!location) return jar;
    const next = new URL(location, current);
    if (next.protocol !== 'https:') throw new Error('ptlogin2 jump redirected outside HTTPS');
    current = next.toString();
  }
  return jar;
}

function jarToHeader(jar: Map<string, string>): string {
  return [...jar]
    .filter(([, value]) => value !== '')
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

function qzoneCookieHeader(jar: Map<string, string>, uin: string, skey: string, pskey: string) {
  const cookie = new Map(jar);
  cookie.set('uin', cookie.get('uin') || `o${uin}`);
  cookie.set('p_uin', cookie.get('p_uin') || `o${uin}`);
  if (skey) cookie.set('skey', skey);
  cookie.set('p_skey', pskey);
  return jarToHeader(cookie);
}

/** Create a provider bound to one account's OIDB session. */
export function createOidbWebCredentials(options: OidbWebCredentialOptions): WebCredentialSource {
  const { native, sessionId, uin } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const pskeyByDomain = new Map<string, string>();
  const cookieJars = new Map<string, Map<string, string>>();

  // Start the one account-wide skey acquisition immediately. Failure to obtain
  // skey must not suppress domain p_skey operations that only need OIDB.
  const skeyTask = (async () => {
    try {
      const clientKey = await FetchClientKey.invoke(native, sessionId);
      const jar = await collectQzoneCookieJar(
        clientKey.clientKey,
        clientKey.keyIndex,
        uin,
        fetchImpl,
      );
      cookieJars.set(QZONE_DOMAIN, jar);
      return jar.get('skey') ?? '';
    } catch {
      return '';
    }
  })();

  async function fetchPskey(domain: string): Promise<string> {
    const pskey = await FetchPskeyOidb.invoke(native, sessionId, domain);
    if (!pskey) throw new Error(`OIDB 0x102a_0 returned no p_skey for ${domain}`);
    pskeyByDomain.set(domain, pskey);
    return pskey;
  }

  return {
    async forDomain(domain: string): Promise<WebCredential> {
      const pskeyTask = pskeyByDomain.get(domain)
        ? Promise.resolve(pskeyByDomain.get(domain) as string)
        : fetchPskey(domain);
      const [skey, pskey] = await Promise.all([skeyTask, pskeyTask]);
      const jar = cookieJars.get(domain);
      if (domain === QZONE_DOMAIN && jar) {
        return {
          uin,
          skey,
          pskey,
          cookie: qzoneCookieHeader(jar, uin, skey, pskey),
        };
      }
      return { uin, skey, pskey };
    },

    invalidate(domain: string): void {
      pskeyByDomain.delete(domain);
    },
  };
}
