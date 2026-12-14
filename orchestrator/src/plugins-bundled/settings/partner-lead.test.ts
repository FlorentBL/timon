/**
 * The partner program application against a simulated site (a loopback HTTP server), never
 * the real one: the contract's body, the token kept and replaced, the retries
 * (offline, 429) that wait for their turn, the refusals (400, 413) that are
 * never retried, and the withdrawal (204, 404, offline). Neither the address
 * nor the token ever reaches a log line.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const {
  AgencyApplication, CONSENT_VERSION, PARTNER_LEADS_URL, PartnerLeads, RETRY_BASE_MS, normalizeLocale, partnersDestination, partnersServerOverride,
} = await import('./partner-lead.js');

type Hit = { method: string; url: string; body: Record<string, unknown> };
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

/** The site, simulated: records each request and answers with the next scripted reply. */
async function fakeSite(): Promise<{ hits: Hit[]; replies: Reply[]; url: string; close: () => Promise<void> }> {
  const hits: Hit[] = [];
  const replies: Reply[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => { raw += chunk.toString('utf8'); });
    req.on('end', () => {
      hits.push({ method: req.method ?? '', url: req.url ?? '', body: raw ? JSON.parse(raw) as Record<string, unknown> : {} });
      const reply = replies.shift() ?? { status: 500 };
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  return {
    hits, replies,
    url: `http://127.0.0.1:${port}/api/partners/leads`,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** A port nobody listens on: what an offline machine sees. */
async function deadUrl(): Promise<string> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}/api/partners/leads`;
}

const EMAIL = '  Boss@Agency.Example ';
const APPLICATION = { agencyName: 'Acme Agency', firstName: 'Ada', lastName: 'Lovelace', country: 'FR', phone: '+33 1 23 45 67 89', message: 'We run agents for 12 clients.' };
const NORMALIZED = 'boss@agency.example';

function setup(destination: () => string | null): { leads: InstanceType<typeof PartnerLeads>; file: string; logs: string[]; clock: { now: number } } {
  const file = join(mkdtempSync(join(tmpdir(), 'timon-leads-')), 'partner-leads.json');
  const logs: string[] = [];
  const clock = { now: 1_000_000 };
  const leads = new PartnerLeads({
    file, destination, now: () => clock.now, appVersion: () => '0.1.8-rc.2', timeoutMs: 2_000, log: (line) => logs.push(line),
  });
  return { leads, file, logs, clock };
}

test('a lead is POSTed on the exact contract and its token kept, 0600, never logged', async () => {
  const site = await fakeSite();
  try {
    const { leads, file, logs } = setup(() => site.url);
    site.replies.push({ status: 201, body: { withdrawToken: 'tok-1' } });
    const view = await leads.subscribe('u1', EMAIL, 'fr-FR', APPLICATION);
    assert.equal(view.state, 'subscribed');
    assert.equal(view.email, NORMALIZED);
    assert.deepEqual(site.hits, [{
      method: 'POST', url: '/api/partners/leads',
      body: {
        email: NORMALIZED, usageKind: 'agency', locale: 'fr-FR', appVersion: '0.1.8-rc.2', consentVersion: CONSENT_VERSION,
        agencyName: 'Acme Agency', firstName: 'Ada', lastName: 'Lovelace', country: 'FR', phone: '+33 1 23 45 67 89', message: 'We run agents for 12 clients.',
      },
    }]);
    assert.equal(CONSENT_VERSION, '2026-12-01');
    assert.match(readFileSync(file, 'utf8'), /tok-1/);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /Lovelace|Acme/, 'the application is not kept once the site took it');
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(logs, []);
  } finally {
    await site.close();
  }
});

test('a new POST replaces the token: the latest one is kept and withdraws', async () => {
  const site = await fakeSite();
  try {
    const { leads, file } = setup(() => site.url);
    site.replies.push({ status: 201, body: { withdrawToken: 'tok-old' } }, { status: 201, body: { withdrawToken: 'tok-new' } }, { status: 204 });
    await leads.subscribe('u1', EMAIL, 'fr', APPLICATION);
    await leads.subscribe('u1', 'other@agency.example', 'fr', APPLICATION);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /tok-old/);
    const view = await leads.withdraw('u1');
    assert.equal(view.state, 'none');
    assert.deepEqual(site.hits[2], { method: 'DELETE', url: '/api/partners/leads', body: { withdrawToken: 'tok-new' } });
    assert.doesNotMatch(readFileSync(file, 'utf8'), /tok-new|agency\.example/, 'nothing of the lead is left on the machine');
  } finally {
    await site.close();
  }
});

test('429: the lead waits for its turn (Retry-After), no tight loop, then goes', async () => {
  const site = await fakeSite();
  try {
    const { leads, clock, logs } = setup(() => site.url);
    site.replies.push({ status: 429, headers: { 'retry-after': '600' } });
    const view = await leads.subscribe('u1', EMAIL, 'pt-BR', APPLICATION);
    assert.equal(view.state, 'pending');
    assert.equal(view.error, 'rate_limited');
    await leads.tick();
    await leads.tick();
    assert.equal(site.hits.length, 1, 'nothing is due yet');
    clock.now += 599_000;
    await leads.tick();
    assert.equal(site.hits.length, 1, 'Retry-After is honoured');
    clock.now += 2_000;
    site.replies.push({ status: 201, body: { withdrawToken: 'tok' } });
    await leads.tick();
    assert.equal(site.hits.length, 2);
    assert.equal(leads.view('u1').state, 'subscribed');
    assert.ok(logs.every((line) => !line.includes('agency.example') && !line.includes('tok')), 'no address nor token in a log');
  } finally {
    await site.close();
  }
});

test('offline: the lead stays pending on a growing delay, and goes at the next start once online', async () => {
  let url = await deadUrl();
  const { leads, clock, logs } = setup(() => url);
  const view = await leads.subscribe('u1', EMAIL, 'fr', APPLICATION);
  assert.equal(view.state, 'pending');
  assert.equal(view.error, 'unreachable');
  clock.now += RETRY_BASE_MS;
  await leads.tick();
  clock.now += RETRY_BASE_MS;
  await leads.tick();
  assert.equal(leads.view('u1').state, 'pending', 'second retry not due yet: the delay doubled');
  assert.equal(logs.length, 1, 'one line per kind of failure, not one per attempt');
  const site = await fakeSite();
  try {
    url = site.url;
    site.replies.push({ status: 201, body: { withdrawToken: 'tok' } });
    leads.resetSchedule();
    await leads.tick();
    assert.equal(site.hits.length, 1);
    assert.equal(leads.view('u1').state, 'subscribed');
  } finally {
    await site.close();
  }
});

test('400 and 413 are never retried and read as an error', async () => {
  const site = await fakeSite();
  try {
    const { leads, clock } = setup(() => site.url);
    site.replies.push({ status: 400, body: { error: 'invalid email boss@agency.example' } });
    const invalid = await leads.subscribe('u1', EMAIL, 'fr', APPLICATION);
    assert.deepEqual([invalid.state, invalid.error], ['rejected', 'invalid']);
    site.replies.push({ status: 413 });
    const large = await leads.subscribe('u2', EMAIL, 'fr', APPLICATION);
    assert.deepEqual([large.state, large.error], ['rejected', 'too_large']);
    clock.now += 24 * 3_600_000;
    leads.resetSchedule();
    await leads.tick();
    assert.equal(site.hits.length, 2, 'a refusal is not tried again, even at the next start');
  } finally {
    await site.close();
  }
});

test('withdrawal: 404 counts as done and erases the token; offline it waits and is sent later', async () => {
  const site = await fakeSite();
  try {
    const { leads, file, clock } = setup(() => site.url);
    site.replies.push({ status: 201, body: { withdrawToken: 'tok-a' } }, { status: 404 });
    await leads.subscribe('u1', EMAIL, 'fr', APPLICATION);
    assert.equal((await leads.withdraw('u1')).state, 'none');
    assert.doesNotMatch(readFileSync(file, 'utf8'), /tok-a/);

    site.replies.push({ status: 201, body: { withdrawToken: 'tok-b' } }, { status: 503 }, { status: 204 });
    await leads.subscribe('u2', EMAIL, 'fr', APPLICATION);
    assert.equal((await leads.withdraw('u2')).state, 'withdrawing');
    clock.now += RETRY_BASE_MS;
    await leads.tick();
    assert.equal(leads.view('u2').state, 'none');
    assert.deepEqual(site.hits.at(-1), { method: 'DELETE', url: '/api/partners/leads', body: { withdrawToken: 'tok-b' } });
  } finally {
    await site.close();
  }
});

test('a lead never sent is withdrawn on the spot; without a destination nothing is attempted', async () => {
  const { leads } = setup(() => null);
  const view = await leads.subscribe('u1', EMAIL, 'fr', APPLICATION);
  assert.deepEqual([view.state, view.error], ['pending', 'unavailable']);
  assert.equal((await leads.withdraw('u1')).state, 'none');
});

test('the destination: the real site from any daemon, a loopback stand-in first, never under a test', () => {
  assert.equal(PARTNER_LEADS_URL, 'https://timon-ai.com/api/partners/leads');
  assert.equal(partnersDestination({}, false), PARTNER_LEADS_URL, 'packaged or from source, outside a test');
  assert.equal(partnersDestination({}), null, 'this suite runs under the runner: read from the process, not only the env passed');
  assert.equal(partnersDestination({ NODE_ENV: 'test' }), null);
  assert.equal(partnersDestination({ NODE_TEST_CONTEXT: 'child' }, true), null);
  assert.equal(partnersDestination({ TIMON_PARTNERS_SERVER: 'http://127.0.0.1:9' }, false), 'http://127.0.0.1:9/api/partners/leads', 'the stand-in comes first');
  assert.equal(partnersDestination({ TIMON_PARTNERS_SERVER: 'http://127.0.0.1:9' }), 'http://127.0.0.1:9/api/partners/leads');
  assert.equal(partnersDestination({ TIMON_PARTNERS_SERVER: 'https://evil.example' }, false), PARTNER_LEADS_URL, 'a non-loopback stand-in is ignored');
  assert.equal(partnersServerOverride('https://evil.example'), null);
  assert.equal(partnersServerOverride('http://user:pw@127.0.0.1:9'), null);
});

test('a daemon under test never reaches timon-ai.com, whatever its environment says', async () => {
  const saved = process.env.TIMON_PARTNERS_SERVER;
  delete process.env.TIMON_PARTNERS_SERVER;
  const urls: string[] = [];
  try {
    const leads = new PartnerLeads({
      file: join(mkdtempSync(join(tmpdir(), 'timon-leads-prod-')), 'partner-leads.json'),
      // The default destination, as the daemon builds it.
      fetch: (async (url: string | URL | Request) => { urls.push(String(url)); return Response.json({ withdrawToken: 'x' }, { status: 201 }); }) as typeof fetch,
      log: () => undefined,
    });
    const view = await leads.subscribe('u1', EMAIL, 'fr', APPLICATION);
    await leads.tick();
    assert.deepEqual(urls, [], 'no request at all');
    assert.deepEqual([view.state, view.error], ['pending', 'unavailable']);
  } finally {
    if (saved !== undefined) process.env.TIMON_PARTNERS_SERVER = saved;
  }
});

test('locales take the contract\'s three shapes', () => {
  assert.equal(normalizeLocale('fr'), 'fr');
  assert.equal(normalizeLocale('fr-fr'), 'fr-FR');
  assert.equal(normalizeLocale('pt_BR'), 'pt-BR');
  assert.equal(normalizeLocale('zh-Hans-CN'), null);
  assert.equal(normalizeLocale('english'), null);
});

test('empty optional fields are left out of the body, never sent blank', async () => {
  const site = await fakeSite();
  try {
    const { leads } = setup(() => site.url);
    site.replies.push({ status: 201, body: { withdrawToken: 'tok' } });
    const parsed = AgencyApplication.parse({ agencyName: ' Acme ', firstName: 'Ada', lastName: 'L', country: 'BE', phone: ' ', message: '' });
    await leads.subscribe('u1', EMAIL, 'nl', parsed);
    assert.deepEqual(Object.keys(site.hits[0]!.body), [
      'email', 'usageKind', 'locale', 'appVersion', 'consentVersion', 'agencyName', 'firstName', 'lastName', 'country',
    ]);
    assert.equal(site.hits[0]!.body.agencyName, 'Acme');
  } finally {
    await site.close();
  }
});

test('while it waits, the application is kept; a refusal drops it', async () => {
  let url = await deadUrl();
  const { leads, file, clock } = setup(() => url);
  await leads.subscribe('u1', EMAIL, 'fr', APPLICATION);
  assert.match(readFileSync(file, 'utf8'), /Lovelace/, 'needed to send it later');
  const site = await fakeSite();
  try {
    url = site.url;
    site.replies.push({ status: 400 });
    clock.now += RETRY_BASE_MS;
    await leads.tick();
    assert.equal(leads.view('u1').state, 'rejected');
    assert.equal(site.hits[0]!.body.lastName, 'Lovelace');
    assert.doesNotMatch(readFileSync(file, 'utf8'), /Lovelace/);
  } finally {
    await site.close();
  }
});

test('the form\'s rules, as the site holds them', () => {
  const ok = { agencyName: 'A', firstName: 'B', lastName: 'C', country: 'FR' };
  assert.equal(AgencyApplication.safeParse(ok).success, true);
  for (const bad of [
    { ...ok, agencyName: '' },
    { ...ok, agencyName: '   ' },
    { ...ok, agencyName: 'x'.repeat(121) },
    { ...ok, agencyName: 'two\nlines' },
    { ...ok, firstName: 'x'.repeat(81) },
    { ...ok, lastName: '' },
    { ...ok, country: '' },
    { ...ok, country: 'F1' },
    { ...ok, country: 'FRA' },
    { ...ok, phone: '+33 (0)1 23-45.67' + '8'.repeat(20) },
    { ...ok, phone: '06 12 ab' },
    { ...ok, message: 'x'.repeat(2001) },
  ]) assert.equal(AgencyApplication.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 80));
  assert.equal(AgencyApplication.safeParse({ ...ok, phone: '+33 (0)1 23-45.67', message: 'x'.repeat(2000), agencyName: 'x'.repeat(120) }).success, true);
  assert.equal(AgencyApplication.parse({ ...ok, country: ' be ' }).country, 'BE', 'the country leaves in capitals');
  assert.equal(AgencyApplication.parse({ ...ok, agencyName: `  ${'x'.repeat(120)}  ` }).agencyName.length, 120, 'trimmed before the length check');
});

test('a request left waiting by an earlier version, without an application, is set aside and never sent', async () => {
  const site = await fakeSite();
  try {
    const { leads, file } = setup(() => site.url);
    writeFileSync(file, JSON.stringify({ version: 1, leads: { u1: {
      state: 'pending', email: NORMALIZED, locale: 'fr', requestedAt: 1, attempts: 2, nextAttemptAt: 0,
    } } }));
    await leads.tick();
    assert.equal(site.hits.length, 0);
    assert.deepEqual([leads.view('u1').state, leads.view('u1').error], ['rejected', 'refused']);
  } finally {
    await site.close();
  }
});

/** The body the site receives, for one application. */
async function posted(application: Record<string, unknown>): Promise<{ body: Record<string, unknown>; bytes: number }> {
  const site = await fakeSite();
  try {
    const { leads } = setup(() => site.url);
    site.replies.push({ status: 201, body: { withdrawToken: 'tok' } });
    await leads.subscribe('u1', EMAIL, 'zh-CN', AgencyApplication.parse(application));
    const body = site.hits[0]!.body;
    return { body, bytes: Buffer.byteLength(JSON.stringify(body)) };
  } finally {
    await site.close();
  }
}

const noNull = (body: Record<string, unknown>): boolean => Object.values(body).every((value) => value !== null && value !== '');

test('the exact shape sent: a full application, and one without phone nor message', async () => {
  const full = await posted({ ...APPLICATION, country: 'fr' });
  assert.deepEqual(full.body, {
    email: NORMALIZED, usageKind: 'agency', locale: 'zh-CN', appVersion: '0.1.8-rc.2', consentVersion: '2026-12-01',
    agencyName: 'Acme Agency', firstName: 'Ada', lastName: 'Lovelace', country: 'FR', phone: '+33 1 23 45 67 89', message: 'We run agents for 12 clients.',
  });
  assert.ok(noNull(full.body));
  for (const omitted of [{}, { phone: '', message: '' }, { phone: '   ', message: ' \n ' }]) {
    const short = await posted({ agencyName: 'Acme Agency', firstName: 'Ada', lastName: 'Lovelace', country: 'FR', ...omitted });
    assert.deepEqual(short.body, {
      email: NORMALIZED, usageKind: 'agency', locale: 'zh-CN', appVersion: '0.1.8-rc.2', consentVersion: '2026-12-01',
      agencyName: 'Acme Agency', firstName: 'Ada', lastName: 'Lovelace', country: 'FR',
    }, JSON.stringify(omitted));
    assert.equal('phone' in short.body || 'message' in short.body, false);
    assert.ok(noNull(short.body));
  }
});

test('the body stays under the site\'s 16 KiB: 2,000 CJK characters, and the worst escaping the rules allow', async () => {
  const cjk = await posted({ ...APPLICATION, agencyName: '代'.repeat(120), firstName: '名'.repeat(80), lastName: '姓'.repeat(80), message: '合'.repeat(2000) });
  assert.equal((cjk.body.message as string).length, 2000);
  assert.ok(cjk.bytes < 16 * 1024, `${cjk.bytes} bytes`);
  // A control character is the costliest: six bytes once JSON-escaped.
  const worst = await posted({ ...APPLICATION, agencyName: '代'.repeat(120), firstName: '\u0001'.repeat(80), lastName: '\u0001'.repeat(80), message: `x${'\u0001'.repeat(1998)}x` });
  assert.ok(worst.bytes < 16 * 1024, `${worst.bytes} bytes`);
});
