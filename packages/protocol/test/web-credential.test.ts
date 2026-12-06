/**
 * web 凭据来源（账号级 OIDB ClientKey → 一次 QZone jump；各域 p_skey 单独走 OIDB `0x102a_0`）。
 *
 * 离线用例：fake native 回 OIDB 响应，fake fetch 回带 Set-Cookie 的跳转链。
 * 验的是「票怎么来」和缓存/失效语义 —— 真机验收见 TODO §12.8 P8.6。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encode } from '../src/protobuf';
import { FetchClientKey } from '../src/oidb/misc/fetch-client-key';
import { FetchPskeyOidb } from '../src/oidb/misc/fetch-pskey';
import { computeBkn, cookieHeader, withRetry, WebAuthError } from '../src/web/credential';
import { createOidbWebCredentials } from '../src/web/credentials-oidb';

const SESSION = 7;

interface Call {
  command: number;
  subCommand: number;
}

function clientKeyBytes(): Uint8Array {
  return encode(FetchClientKey.respSchema, {
    keyIndex: 19,
    clientKey: 'CLIENTKEY',
    expireTime: 1800,
  });
}

function pskeyBytes(values: Record<string, string>): Uint8Array {
  return encode(FetchPskeyOidb.respSchema, {
    items: Object.entries(values).map(([domain, pskey]) => ({ domain, pskey, expireTime: 0 })),
  });
}

function fakeNative(
  calls: Call[],
  pskey: string | null | (() => string),
): { sendOidbPacket: (...args: unknown[]) => Promise<Uint8Array> } {
  let reads = 0;
  return {
    sendOidbPacket: async (...args: unknown[]) => {
      const [sessionId, command, subCommand] = args as [number, number, number];
      assert.equal(sessionId, SESSION);
      calls.push({ command, subCommand });
      if (command === 0x102a && subCommand === 1) return clientKeyBytes();
      if (command === 0x102a && subCommand === 0) {
        if (!pskey) throw new Error('OIDB p_skey unavailable');
        const value = typeof pskey === 'function' ? pskey() : pskey;
        reads += 1;
        return pskeyBytes({
          'qzone.qq.com': value,
          'vip.qq.com': `VIP_${reads}`,
        });
      }
      throw new Error(`unexpected oidb ${command}_${subCommand}`);
    },
  };
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

/** 跳转链的终点：200 + Set-Cookie（没有 location）。 */
function landing(cookies: string[]): Response {
  const headers = new Headers();
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 200, headers });
}

test('bkn 是 djb2 31 位；cookieHeader 优先用完整 jar', () => {
  assert.equal(computeBkn(''), 5381);
  assert.equal(computeBkn('abc'), computeBkn('abc'));
  assert.ok(computeBkn('p_skey-value') <= 0x7fffffff);

  assert.equal(
    cookieHeader({ uin: '10001', skey: 'S', pskey: '' }),
    'uin=o10001; skey=S; p_uin=o10001',
  );
  assert.equal(
    cookieHeader({ uin: '10001', skey: 'S', pskey: 'P', cookie: 'a=1; b=2' }),
    'a=1; b=2',
  );
});

test('provider start makes one global QZone jump and each domain p_skey comes from OIDB', async () => {
  const calls: Call[] = [];
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    if (urls.length === 1) {
      return redirect('https://ssl.ptlogin2.qq.com/step2', [
        'skey=GLOBAL_SKEY; Path=/',
        'p_skey=JUMP_PSK; Domain=.qq.com; Path=/',
        'pt4_token=T; Path=/',
      ]);
    }
    return landing(['RK=QZONE_RK; Domain=.qq.com; Path=/', 'ptcz=QZONE_PTCZ; Path=/']);
  }) as unknown as typeof fetch;

  const source = createOidbWebCredentials({
    native: fakeNative(calls, 'OIDB_PSK'),
    sessionId: SESSION,
    uin: '10001',
    fetchImpl,
  });

  const credential = await source.forDomain('qzone.qq.com');
  assert.equal(credential.uin, '10001');
  assert.equal(credential.skey, 'GLOBAL_SKEY');
  assert.equal(credential.pskey, 'OIDB_PSK');
  assert.match(credential.cookie ?? '', /pt4_token=T/);
  assert.match(credential.cookie ?? '', /RK=QZONE_RK/);
  assert.match(credential.cookie ?? '', /p_skey=OIDB_PSK/);
  assert.doesNotMatch(credential.cookie ?? '', /JUMP_PSK/);

  const jump = new URL(urls[0]!);
  assert.equal(jump.origin, 'https://ssl.ptlogin2.qq.com');
  assert.equal(jump.searchParams.get('clientkey'), 'CLIENTKEY');
  assert.equal(jump.searchParams.get('keyindex'), '19');
  assert.equal(jump.searchParams.get('clientuin'), '10001');

  const again = await source.forDomain('qzone.qq.com');
  assert.equal(again.pskey, 'OIDB_PSK');
  assert.equal(urls.length, 2);
  assert.deepEqual(
    calls.map((call) => `${call.command}_${call.subCommand}`),
    ['4138_1', '4138_0'],
  );

  const vip = await source.forDomain('vip.qq.com');
  assert.equal(vip.pskey, 'VIP_2');
  assert.equal(vip.skey, 'GLOBAL_SKEY');
  assert.equal(vip.cookie, undefined);
  assert.equal(urls.length, 2);
  assert.deepEqual(
    calls.map((call) => `${call.command}_${call.subCommand}`),
    ['4138_1', '4138_0', '4138_0'],
  );
});

test('p_skey OIDB failure does not start another jump or use a fallback', async () => {
  const calls: Call[] = [];
  let hits = 0;
  const fetchImpl = (async () => {
    hits += 1;
    return landing(['skey=GLOBAL_SKEY; Path=/']);
  }) as unknown as typeof fetch;

  const source = createOidbWebCredentials({
    native: fakeNative(calls, null),
    sessionId: SESSION,
    uin: '10001',
    fetchImpl,
  });

  await assert.rejects(source.forDomain('qzone.qq.com'), /OIDB p_skey unavailable/);
  assert.equal(hits, 1);
  assert.deepEqual(
    calls.map((call) => `${call.command}_${call.subCommand}`),
    ['4138_1', '4138_0'],
  );
});

test('invalidate refreshes only the domain p_skey and reuses global skey and QZone jar', async () => {
  const calls: Call[] = [];
  let hits = 0;
  let reads = 0;
  const fetchImpl = (async () => {
    hits += 1;
    return landing([`skey=GLOBAL_${hits}; Path=/`, `RK=QZONE_RK_${hits}; Path=/`]);
  }) as unknown as typeof fetch;
  const source = createOidbWebCredentials({
    native: fakeNative(calls, () => `P${++reads}`),
    sessionId: SESSION,
    uin: '10001',
    fetchImpl,
  });

  assert.equal((await source.forDomain('qzone.qq.com')).pskey, 'P1');
  source.invalidate?.('qzone.qq.com');
  const refreshed = await source.forDomain('qzone.qq.com');
  assert.equal(refreshed.pskey, 'P2');
  assert.equal(refreshed.skey, 'GLOBAL_1');
  assert.match(refreshed.cookie ?? '', /RK=QZONE_RK_1/);
  assert.equal(hits, 1);
  assert.deepEqual(
    calls.map((call) => `${call.command}_${call.subCommand}`),
    ['4138_1', '4138_0', '4138_0'],
  );
});

test('withRetry 只在 WebAuthError 时换票重试一次', async () => {
  let invalidated = 0;
  let attempts = 0;
  const source = {
    forDomain: async () => ({ uin: '1', skey: 's', pskey: 'p' }),
    invalidate: () => {
      invalidated += 1;
    },
  };

  const ok = await withRetry(source, 'qzone.qq.com', async () => 'ok');
  assert.equal(ok, 'ok');
  assert.equal(invalidated, 0);

  const result = await withRetry(source, 'qzone.qq.com', async () => {
    attempts += 1;
    if (attempts === 1) throw new WebAuthError('expired', -3000);
    return 'retried';
  });
  assert.equal(result, 'retried');
  assert.equal(invalidated, 1);
  assert.equal(attempts, 2);

  await assert.rejects(
    withRetry(source, 'qzone.qq.com', async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(invalidated, 1);
});
