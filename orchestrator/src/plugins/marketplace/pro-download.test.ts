/**
 * Where the licence token may go, and when (`pro-download.ts`): the official
 * catalog only, never after a redirect, renewed by the licence loop before it
 * expires or once after the site refused it. The refusals are the site's own
 * (`fixtures/plugin-download.json`), as is the index that marks a plugin Pro.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { BRAND } = await import('../../brand.js');
const { ArchiveError } = await import('./archive.js');
const { CatalogIndexPayloadSchema } = await import('./contract.js');
const { fetchProArchive, ProDownloadError, TOKEN_MARGIN_SECONDS } = await import('./pro-download.js');
type ProLicence = import('./pro-download.js').ProLicence;

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = <T>(name: string): T => JSON.parse(readFileSync(join(fixtures, name), 'utf8')) as T;

const NOW = 1_800_000_000;
const ARCHIVE = Buffer.from('a pro archive');
const ENTRY = {
  url: `${BRAND.catalogUrl}/dl/multi-user/1.0.0.tgz`,
  size: ARCHIVE.length,
  sha256: createHash('sha256').update(ARCHIVE).digest('hex'),
};
const STORAGE = 'https://storage.example.net/signed/multi-user.tgz?sig=abc';

/** A token the daemon only reads the expiry of. */
function token(lifetime: number, mark = 'first'): string {
  return `h.${Buffer.from(JSON.stringify({ exp: NOW + lifetime })).toString('base64url')}.signature-${mark}`;
}

type State = ReturnType<ProLicence['read']>;

function fakeLicence(opts: { state?: Partial<State>; token?: string | null; onRenew?: (licence: { state: State; token: string | null }) => void } = {}) {
  const held = {
    state: { paid: true, lapse: null, offline: false, ...opts.state } as State,
    token: opts.token === undefined ? token(3600) : opts.token,
    renewals: 0,
  };
  const licence: ProLicence = {
    read: () => held.state,
    token: () => held.token,
    renew: async () => { held.renewals += 1; opts.onRenew?.(held); },
  };
  return { held, licence };
}

type Request = { url: string; authorization: string | null };

/** A catalog answering each request for the archive with the next of `answers`, then the last. */
function fakeCatalog(...answers: Array<() => Response>) {
  const requests: Request[] = [];
  let served = 0;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    requests.push({ url, authorization: new Headers(init.headers).get('authorization') });
    if (url === STORAGE) return new Response(new Uint8Array(ARCHIVE));
    const answer = answers[Math.min(served, answers.length - 1)] ?? bytes;
    served += 1;
    return answer();
  };
  return { requests, fetch };
}
const bytes = (): Response => new Response(new Uint8Array(ARCHIVE));
const redirect = (location: string) => (): Response => new Response(null, { status: 302, headers: { location } });
const refused = (status: number, error: string) => (): Response => new Response(JSON.stringify({ error }), { status });

function run(
  catalog: ReturnType<typeof fakeCatalog>, licence: ProLicence,
  opts: { entry?: typeof ENTRY; origin?: string; allowed?: boolean } = {},
): Promise<Buffer> {
  return fetchProArchive(opts.entry ?? ENTRY, {
    allowed: () => opts.allowed ?? true,
    catalog: () => opts.origin ?? BRAND.catalogUrl,
    licence,
    fetch: catalog.fetch,
    now: () => NOW,
  });
}

async function refusal(promise: Promise<Buffer>): Promise<string> {
  const error = await promise.then(() => assert.fail('expected a refusal'), (caught: unknown) => caught);
  assert.ok(error instanceof ProDownloadError, String(error));
  assert.doesNotMatch(`${error.message}${error.stack ?? ''}`, /signature-/, 'no token in an error');
  return error.code;
}

test('the token travels to the official catalog, and is dropped at the redirect', async () => {
  for (const location of [STORAGE, `${BRAND.catalogUrl}/signed/multi-user.tgz`]) {
    const catalog = fakeCatalog(redirect(location), bytes);
    const { licence } = fakeLicence();
    assert.deepEqual(await run(catalog, licence), ARCHIVE);
    assert.deepEqual(catalog.requests.map((r) => r.authorization), [`Bearer ${token(3600)}`, null], location);
  }
});

test('a company catalog, or an archive on another origin, never receives the token', async () => {
  for (const opts of [
    { origin: 'https://catalog.corp.example' },
    { origin: 'https://catalog.corp.example', entry: { ...ENTRY, url: 'https://catalog.corp.example/dl/multi-user/1.0.0.tgz' } },
    { entry: { ...ENTRY, url: 'https://cdn.example.net/multi-user.tgz' } },
  ]) {
    const catalog = fakeCatalog(bytes);
    const { licence } = fakeLicence();
    await run(catalog, licence, opts);
    assert.deepEqual(catalog.requests.map((r) => r.authorization), [null], JSON.stringify(opts));
  }
});

test('without paid rights, or offline, nothing is requested', async () => {
  for (const [state, code] of [
    [{ paid: false }, 'license_required'],
    [{ paid: false, lapse: 'refused' as const }, 'license_inactive'],
    [{ paid: false, lapse: 'offline' as const }, 'license_unreachable'],
  ] as const) {
    for (const origin of [BRAND.catalogUrl, 'https://catalog.corp.example']) {
      const catalog = fakeCatalog(bytes);
      const { licence } = fakeLicence({ state });
      assert.equal(await refusal(run(catalog, licence, { origin })), code);
      assert.deepEqual(catalog.requests, []);
    }
  }
  const catalog = fakeCatalog(bytes);
  await assert.rejects(run(catalog, fakeLicence().licence, { allowed: false }), (error) => error instanceof ArchiveError && error.code === 'offline');
  assert.deepEqual(catalog.requests, []);
});

test('a token about to expire is renewed before it is presented', async () => {
  const catalog = fakeCatalog(bytes);
  const { held, licence } = fakeLicence({ token: token(TOKEN_MARGIN_SECONDS - 1), onRenew: (l) => { l.token = token(3600, 'renewed'); } });
  await run(catalog, licence);
  assert.equal(held.renewals, 1);
  assert.deepEqual(catalog.requests.map((r) => r.authorization), [`Bearer ${token(3600, 'renewed')}`]);

  // The renewal did not go through: an expired token is not sent to be called invalid.
  const unreached = fakeCatalog(bytes);
  assert.equal(await refusal(run(unreached, fakeLicence({ token: token(-1) }).licence)), 'license_unreachable');
  assert.deepEqual(unreached.requests, []);
});

test('license_invalid: one renewal, one more try, never a loop', async () => {
  const renewed = fakeCatalog(refused(401, 'license_invalid'), bytes);
  const first = fakeLicence({ onRenew: (l) => { l.token = token(3600, 'renewed'); } });
  assert.deepEqual(await run(renewed, first.licence), ARCHIVE);
  assert.deepEqual(renewed.requests.map((r) => r.authorization), [`Bearer ${token(3600)}`, `Bearer ${token(3600, 'renewed')}`]);

  const stubborn = fakeCatalog(refused(401, 'license_invalid'));
  const second = fakeLicence();
  assert.equal(await refusal(run(stubborn, second.licence)), 'license_invalid');
  assert.equal(stubborn.requests.length, 2);
  assert.equal(second.held.renewals, 1);

  // The licensing service does not answer: the licence is not called invalid.
  const offline = fakeCatalog(refused(401, 'license_invalid'));
  const third = fakeLicence({ onRenew: (l) => { l.state = { ...l.state, offline: true }; } });
  assert.equal(await refusal(run(offline, third.licence)), 'license_unreachable');
  assert.equal(offline.requests.length, 1);
});

test('every refusal of the site\'s contract is read as itself', async () => {
  const contract = fixture<{ pro: { refused: Array<{ status: number; error: string }> } }>('plugin-download.json');
  assert.ok(contract.pro.refused.length >= 5);
  for (const { status, error } of contract.pro.refused) {
    assert.equal(await refusal(run(fakeCatalog(refused(status, error)), fakeLicence().licence)), error);
  }
  // A code under another status is not the site's refusal: a plain failed download.
  for (const answer of [refused(403, 'license_required'), refused(403, 'something_else'), () => new Response('<html>', { status: 403 })]) {
    await assert.rejects(run(fakeCatalog(answer), fakeLicence().licence), (error) => error instanceof ArchiveError && error.code === 'http_status');
  }
});

test('the site\'s signed index marks multi-user Pro, and nothing else', () => {
  const envelope = fixture<{ payload: string }>('catalog-index.json');
  const payload = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8')) as { plugins: Array<Record<string, unknown>> };
  const plugins = CatalogIndexPayloadSchema.parse(payload).plugins;
  assert.deepEqual(plugins.filter((plugin) => plugin.access === 'pro').map((plugin) => plugin.id), ['multi-user']);

  // A tier this daemon does not know sends no token: it is read as absent.
  const unknown = CatalogIndexPayloadSchema.parse({ ...payload, plugins: payload.plugins.map((plugin) => ({ ...plugin, access: 'gold' })) });
  assert.deepEqual(unknown.plugins.map((plugin) => plugin.access), unknown.plugins.map(() => undefined));
});
