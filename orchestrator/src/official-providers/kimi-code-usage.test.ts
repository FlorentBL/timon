/**
 * The plan usage of the `kimi-code` backend (`provider-kimi-code/lib/usage.js`): where the stored sign-in
 * is found, how the `/usages` answer becomes the gauge, and what each failure turns into. Always against a
 * throwaway Kimi home holding a FAKE credentials file and a stubbed fetch: never the real `~/.kimi-code`,
 * never Kimi's API.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { providerRuntime } from '../backends/provider-runtime.js';
import { accountUsageProblems } from '../backends/account-usage.js';
import { isUsageNotSignedInError } from '../backends/usage-error.js';
import type { AccountUsage } from '../backends/types.js';

type Env = Record<string, string | undefined>;
type Usage = {
  getKimiCodeUsage(env?: Env, options?: { force?: boolean }): Promise<AccountUsage | null>;
  usage: { probe(profile?: { env?: Record<string, string> }, options?: { force?: boolean }): Promise<AccountUsage | null> };
};
const mod = await import('../../official-providers/provider-kimi-code/lib/usage.js') as unknown as {
  createKimiCodeUsage(services: { runtime: typeof providerRuntime }, deps?: { fetchImpl?: typeof fetch; now?: () => number }): Usage;
  kimiTokenSlot(endpoint: { oauthHost: string; baseUrl: string }): string;
  parseKimiCodeUsage(payload: unknown, helpers: typeof providerRuntime.usage): AccountUsage | null;
};
const { createKimiCodeUsage, kimiTokenSlot, parseKimiCodeUsage } = mod;

const NOW = Date.parse('2026-12-15T12:00:00Z');
const FAKE_TOKEN = 'fake-access-token-for-tests';
const PAYLOAD = {
  usages: {
    limit_5h: { used_ratio: 0.25, reset_time: '2026-12-15T15:00:00Z' },
    limit_7d: { used_ratio: '0.5', reset_time: '2026-12-20T00:00:00Z' },
    limit_month_total: { used_ratio: 0.1, reset_time: '2027-01-01T00:00:00Z' },
    limit_month_code: { used_ratio: 0.05, reset_time: '2027-01-01T00:00:00Z' },
  },
  boosterWallet: { balance: { type: 'BOOSTER', amount: 5_000_000_000, amountLeft: 2_000_000_000 } },
};

/** A Kimi home of its own, with a fake sign-in in `slot` unless told otherwise. */
function kimiHome(opts: { slot?: string; token?: Record<string, unknown> | null; region?: string } = {}): { env: Env; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'timon-kimi-code-home-'));
  test.after(() => rmSync(dir, { recursive: true, force: true }));
  if (opts.token !== null) {
    mkdirSync(join(dir, 'credentials'), { recursive: true });
    const stored = opts.token ?? { access_token: FAKE_TOKEN, refresh_token: 'fake-refresh', expires_at: NOW / 1000 + 3600, token_type: 'Bearer' };
    writeFileSync(join(dir, 'credentials', `${opts.slot ?? 'kimi-code'}.json`), JSON.stringify(stored));
  }
  if (opts.region) writeFileSync(join(dir, 'region'), `${opts.region}\n`);
  return { env: { KIMI_CODE_HOME: dir }, dir };
}

type Call = { url: string; authorization: string | null };
function stubFetch(answer: () => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') });
    return answer();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function probe(fetchImpl: typeof fetch, now = () => NOW): Usage {
  return createKimiCodeUsage({ runtime: providerRuntime }, { fetchImpl, now });
}

async function notSignedIn(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    assert.ok(isUsageNotSignedInError(error), `expected "not signed in", got ${String(error)}`);
    assert.ok(!(error as Error).message.includes(FAKE_TOKEN), 'the token never reaches an error');
    return error as Error;
  }
  throw new Error('expected a rejection');
}

test('a full answer gives the 5 h, weekly and monthly windows with their resets, and no extra', async () => {
  const { env } = kimiHome();
  const { fetchImpl, calls } = stubFetch(() => Response.json(PAYLOAD));
  const usage = await probe(fetchImpl).getKimiCodeUsage(env);
  assert.deepEqual(usage, {
    windows: {
      five_hour: { utilization: 25, resets_at: '2026-12-15T15:00:00.000Z' },
      seven_day: { utilization: 50, resets_at: '2026-12-20T00:00:00.000Z' },
      monthly: { utilization: 10, resets_at: '2027-01-01T00:00:00.000Z' },
    },
    extra: null,
  });
  assert.deepEqual(accountUsageProblems(usage), []);
  assert.deepEqual(calls, [{ url: 'https://api.kimi.com/coding/v1/usages', authorization: `Bearer ${FAKE_TOKEN}` }]);
});

test('a partial answer keeps what it states: an unreadable window is unavailable, a missing one is left out', () => {
  const usage = parseKimiCodeUsage({
    usages: {
      limit_5h: { used_ratio: 1.4, reset_time: '2026-12-15T15:00:00Z' },
      limit_7d: { used_ratio: 0.3 },
      limit_month_total: { used_ratio: 'n/a', reset_time: '2027-01-01T00:00:00Z' },
    },
  }, providerRuntime.usage);
  assert.deepEqual(usage, {
    windows: { five_hour: { utilization: 100, resets_at: '2026-12-15T15:00:00.000Z' }, seven_day: null, monthly: null },
    extra: null,
  });
  assert.deepEqual(parseKimiCodeUsage({ usages: { limit_5h: { used_ratio: 0, reset_time: '2026-12-15T15:00:00Z' } } }, providerRuntime.usage)?.windows,
    { five_hour: { utilization: 0, resets_at: '2026-12-15T15:00:00.000Z' } });
  assert.equal(parseKimiCodeUsage({ usages: {} }, providerRuntime.usage), null);
  assert.equal(parseKimiCodeUsage({ boosterWallet: {} }, providerRuntime.usage), null);
  assert.equal(parseKimiCodeUsage('nope', providerRuntime.usage), null);
});

test('an answer with no plan window at all is an error, never a zero', async () => {
  const { env } = kimiHome();
  const { fetchImpl } = stubFetch(() => Response.json({ usages: {} }));
  await assert.rejects(probe(fetchImpl).getKimiCodeUsage(env), (error: Error) => !isUsageNotSignedInError(error) && /no plan quota/.test(error.message));
});

test('a 401 is "not signed in", is not cached, and the next reading asks again', async () => {
  const { env } = kimiHome();
  let status = 401;
  const { fetchImpl, calls } = stubFetch(() => (status === 200 ? Response.json(PAYLOAD) : new Response('{"error":"unauthorized"}', { status })));
  const usage = probe(fetchImpl);
  await notSignedIn(usage.getKimiCodeUsage(env));
  status = 200;
  assert.ok(await usage.getKimiCodeUsage(env));
  assert.equal(calls.length, 2);
});

test('a 404 (no usage endpoint for this account) is "no gauge", not an outage', async () => {
  const { env } = kimiHome();
  const { fetchImpl } = stubFetch(() => new Response('not found', { status: 404 }));
  assert.equal(await probe(fetchImpl).getKimiCodeUsage(env), null);
});

test('an expired, revoked or absent sign-in is "not signed in", and nothing is sent', async () => {
  const { fetchImpl, calls } = stubFetch(() => Response.json(PAYLOAD));
  const usage = probe(fetchImpl);
  const expired = kimiHome({ token: { access_token: FAKE_TOKEN, refresh_token: 'fake-refresh', expires_at: NOW / 1000 - 1 } });
  assert.match((await notSignedIn(usage.getKimiCodeUsage(expired.env))).message, /expired/);
  const revoked = kimiHome({ token: { access_token: '', refresh_token: '', expires_at: 0 } });
  assert.match((await notSignedIn(usage.getKimiCodeUsage(revoked.env))).message, /revoked/);
  const absent = kimiHome({ token: null });
  assert.match((await notSignedIn(usage.getKimiCodeUsage(absent.env))).message, /kimi login/);
  assert.equal(calls.length, 0);
});

test('a token Kimi renews is read again at the next call: the file is never written', async () => {
  const { env, dir } = kimiHome({ token: { access_token: FAKE_TOKEN, refresh_token: 'fake-refresh', expires_at: NOW / 1000 - 1 } });
  const { fetchImpl, calls } = stubFetch(() => Response.json(PAYLOAD));
  const usage = probe(fetchImpl);
  await notSignedIn(usage.getKimiCodeUsage(env));
  writeFileSync(join(dir, 'credentials', 'kimi-code.json'), JSON.stringify({ access_token: 'renewed-fake', refresh_token: 'fake-refresh-2', expires_at: NOW / 1000 + 900 }));
  assert.ok(await usage.getKimiCodeUsage(env));
  assert.equal(calls[0]?.authorization, 'Bearer renewed-fake');
});

test('a network error is a plain failure without its cause, cached briefly; force asks again', async () => {
  const { env } = kimiHome();
  let fail = true;
  const { fetchImpl, calls } = stubFetch(() => {
    if (fail) throw new TypeError(`fetch failed for ${FAKE_TOKEN} at 10.0.0.1`);
    return Response.json(PAYLOAD);
  });
  let clock = NOW;
  const usage = probe(fetchImpl, () => clock);
  const check = (error: Error) => !isUsageNotSignedInError(error) && /unreachable/.test(error.message)
    && !error.message.includes(FAKE_TOKEN) && !error.message.includes('10.0.0.1');
  await assert.rejects(usage.getKimiCodeUsage(env), check);
  fail = false;
  await assert.rejects(usage.getKimiCodeUsage(env), check);
  assert.equal(calls.length, 1, 'a failure is not retried at the polling rate');
  clock += 31_000;
  assert.ok(await usage.getKimiCodeUsage(env));
  assert.equal(calls.length, 2);
});

test('a good reading is cached for a minute, and a forced one skips the cache', async () => {
  const { env } = kimiHome();
  const { fetchImpl, calls } = stubFetch(() => Response.json(PAYLOAD));
  let clock = NOW;
  const usage = probe(fetchImpl, () => clock);
  await usage.getKimiCodeUsage(env);
  await usage.getKimiCodeUsage(env);
  assert.equal(calls.length, 1);
  await usage.getKimiCodeUsage(env, { force: true });
  assert.equal(calls.length, 2);
  clock += 61_000;
  await usage.getKimiCodeUsage(env);
  assert.equal(calls.length, 3);
});

test('a server error names its status only', async () => {
  const { env } = kimiHome();
  const { fetchImpl } = stubFetch(() => new Response('internal detail', { status: 503 }));
  await assert.rejects(probe(fetchImpl).getKimiCodeUsage(env), (error: Error) => error.message === 'Kimi Code usage unavailable (HTTP 503); retry shortly');
});

test('the global region: its slot, from the home\'s `region` file, asks api.kimi.ai', async () => {
  // Kimi Code 2.10.0's slot for the global pair: `kimi-code-env-` + the first 16 hex of the SHA-256 of
  // `{"oauthHost":"https://auth.kimi.ai","baseUrl":"https://api.kimi.ai/coding/v1"}`.
  const slot = 'kimi-code-env-0e4f99c69cc27850';
  assert.equal(kimiTokenSlot({ oauthHost: 'https://auth.kimi.ai/', baseUrl: 'https://api.kimi.ai/coding/v1/' }), slot);
  assert.equal(kimiTokenSlot({ oauthHost: 'https://auth.kimi.com', baseUrl: 'https://api.kimi.com/coding/v1' }), 'kimi-code');
  const { fetchImpl, calls } = stubFetch(() => Response.json(PAYLOAD));
  const usage = probe(fetchImpl);
  await usage.getKimiCodeUsage(kimiHome({ slot, region: 'global' }).env);
  // Without the marker the default region is tried first, then the global one.
  await usage.getKimiCodeUsage(kimiHome({ slot }).env);
  assert.deepEqual(calls.map((c) => c.url), ['https://api.kimi.ai/coding/v1/usages', 'https://api.kimi.ai/coding/v1/usages']);
});

test('`KIMI_CODE_BASE_URL` picks the base and its own slot, as in Kimi Code', async () => {
  const base = 'https://kimi.example.test/coding/v1';
  const slot = kimiTokenSlot({ oauthHost: 'https://auth.kimi.com', baseUrl: base });
  assert.match(slot, /^kimi-code-env-[0-9a-f]{16}$/);
  const { env } = kimiHome({ slot });
  const { fetchImpl, calls } = stubFetch(() => Response.json(PAYLOAD));
  await probe(fetchImpl).getKimiCodeUsage({ ...env, KIMI_CODE_BASE_URL: `${base}/` });
  assert.equal(calls[0]?.url, `${base}/usages`);
});

test('the strategy reads the profile\'s environment, its Kimi home included', async () => {
  const { env } = kimiHome();
  const { fetchImpl, calls } = stubFetch(() => Response.json(PAYLOAD));
  const usage = await probe(fetchImpl).usage.probe({ env: { KIMI_CODE_HOME: env.KIMI_CODE_HOME! } }, { force: true });
  assert.equal(usage?.windows.five_hour?.utilization, 25);
  assert.equal(calls.length, 1);
});
