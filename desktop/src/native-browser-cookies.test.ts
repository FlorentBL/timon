import assert from 'node:assert/strict';
import test from 'node:test';
import type { Cookie } from 'electron';
import type { CookiesSetDetails } from 'electron';
import {
  ChangeRate, CookieStoreTimeout, describeCookie, describeCookieJar, KEPT_SESSION_COOKIE_DAYS, persistentCopyOf,
  SessionCookieMirror, withDeadline, type MirrorCookies,
} from './native-browser-cookies.js';

const NOW = Date.UTC(2026, 9, 12);
const cookie = (overrides: Partial<Cookie>): Cookie => ({
  name: 'auth', value: 'secret-value', domain: 'x.com', hostOnly: true, path: '/', secure: true,
  httpOnly: true, session: true, sameSite: 'lax', ...overrides,
});

test('a host-only session cookie becomes a persistent copy without a Domain attribute', () => {
  const copy = persistentCopyOf(cookie({}), NOW);
  assert.deepEqual(copy, {
    url: 'https://x.com/', name: 'auth', value: 'secret-value', path: '/', secure: true, httpOnly: true,
    sameSite: 'lax', expirationDate: NOW / 1000 + KEPT_SESSION_COOKIE_DAYS * 86_400,
  });
});

test('a domain session cookie keeps its leading-dot domain, path, flags and SameSite', () => {
  const copy = persistentCopyOf(cookie({ domain: '.x.com', hostOnly: false, path: '/i/api', secure: false, httpOnly: false, sameSite: 'strict' }), NOW);
  assert.equal(copy?.url, 'http://x.com/i/api');
  assert.equal(copy?.domain, '.x.com');
  assert.equal(copy?.path, '/i/api');
  assert.equal(copy?.secure, false);
  assert.equal(copy?.httpOnly, false);
  assert.equal(copy?.sameSite, 'strict');
});

test('persistent cookies are left alone, which also stops the copy from re-triggering itself', () => {
  assert.equal(persistentCopyOf(cookie({ session: false, expirationDate: NOW / 1000 + 60 }), NOW), null);
});

test('cookies whose scope cannot be rebuilt exactly are skipped rather than widened', () => {
  assert.equal(persistentCopyOf(cookie({ name: '__Host-id', hostOnly: false, domain: '.x.com' }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ name: '__Host-id', path: '/sub' }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ name: '__Host-id', secure: false }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ name: '__Secure-id', secure: false }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ sameSite: 'no_restriction', secure: false }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ domain: '::1' }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ domain: '' }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ domain: 'x.com/evil' }), NOW), null);
  assert.equal(persistentCopyOf(cookie({ sameSite: 'other' as Cookie['sameSite'] }), NOW), null);
  assert.ok(persistentCopyOf(cookie({ name: '__Host-id' }), NOW), 'a valid __Host- cookie is kept');
});

test('diagnostics name the cookie, its domain and lifetime, never its value', () => {
  const jar = [cookie({}), cookie({ name: 'ct0', session: false, expirationDate: NOW / 1000 })];
  assert.equal(describeCookie(jar[0]!), 'auth@x.com (session)');
  assert.equal(describeCookie(jar[1]!), `ct0@x.com (${new Date(NOW).toISOString()})`);
  const detailed = describeCookieJar(jar, true);
  const summary = describeCookieJar(jar, false);
  assert.equal(summary, '2 cookie(s), 1 session-only');
  assert.match(detailed, /auth@x\.com.*ct0@x\.com/);
  for (const line of [detailed, summary]) assert.ok(!line.includes('secret-value'));
});

/** A cookie store that records the order of its calls and answers after a chosen delay (or never). */
function fakeStore(jar: Cookie[], behaviour: { setDelay?: (index: number) => number; hang?: Set<'get' | 'set' | 'flush'>; failSet?: (index: number) => boolean } = {}) {
  const calls: string[] = [];
  const sets: CookiesSetDetails[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  const store: MirrorCookies = {
    async get() {
      calls.push('get');
      if (behaviour.hang?.has('get')) return new Promise<Cookie[]>(() => {});
      return jar;
    },
    async set(details) {
      const index = sets.length;
      calls.push('set');
      sets.push(details);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (behaviour.hang?.has('set')) return await new Promise<void>(() => {});
        await wait(behaviour.setDelay?.(index) ?? 0);
        if (behaviour.failSet?.(index)) throw new Error('Failed to set cookie');
      } finally { inFlight -= 1; }
    },
    async flushStore() {
      calls.push('flush');
      if (behaviour.hang?.has('flush')) return new Promise<void>(() => {});
    },
  };
  return { store, calls, sets, maxInFlight: () => maxInFlight };
}

const sessionJar = (count: number): Cookie[] => Array.from({ length: count }, (_, i) => cookie({ name: `s${i}`, value: `value-${i}` }));

test('the snapshot copies every session cookie one after the other, never two sets at once', async () => {
  const lines: string[] = [];
  const jar = [...sessionJar(5), cookie({ name: 'kept', session: false, expirationDate: NOW / 1000 + 60 })];
  const fake = fakeStore(jar, { setDelay: () => 2 });
  const mirror = new SessionCookieMirror(fake.store, { log: (line) => lines.push(line) });
  const result = await mirror.snapshot('stop');
  assert.equal(result.kept, 5);
  assert.equal(result.read, 6);
  assert.equal(fake.maxInFlight(), 1);
  assert.deepEqual(fake.calls, ['get', 'set', 'set', 'set', 'set', 'set']);
  assert.deepEqual(fake.sets.map((set) => set.name), ['s0', 's1', 's2', 's3', 's4']);
  assert.ok(fake.sets.every((set) => set.expirationDate !== undefined), 'each copy is persistent');
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /session cookies \(stop\): 6 read .* 5 kept, 0 failed, sets \d+ ms in total \(slowest \d+ ms\)/);
});

test('the log carries counts and timings, never a cookie value or name', async () => {
  const lines: string[] = [];
  const fake = fakeStore([cookie({ name: 'sid-name', value: 'hunter2-value' })], { failSet: () => true });
  const mirror = new SessionCookieMirror(fake.store, { log: (line) => lines.push(line), verbose: true });
  mirror.noteChange(cookie({}), false);
  await mirror.snapshot('idle');
  await mirror.flush('stop');
  for (const line of lines) {
    assert.ok(!line.includes('hunter2-value'), line);
    assert.ok(!line.includes('sid-name'), line);
  }
  assert.ok(lines.some((line) => /1 failed/.test(line)));
  assert.ok(lines.some((line) => /cookie flush \(stop\) took \d+ ms/.test(line)));
});

test('a second snapshot while one runs joins it instead of setting twice', async () => {
  const fake = fakeStore(sessionJar(3), { setDelay: () => 5 });
  const mirror = new SessionCookieMirror(fake.store, { log: () => {} });
  const [a, b] = await Promise.all([mirror.snapshot('idle'), mirror.snapshot('stop')]);
  assert.equal(a, b);
  assert.equal(fake.sets.length, 3);
  assert.equal(mirror.busy, false);
});

test('a snapshot after the cookies became persistent has nothing left to set', async () => {
  const fake = fakeStore(sessionJar(2));
  const mirror = new SessionCookieMirror(fake.store, { log: () => {} });
  assert.equal((await mirror.snapshot('stop')).kept, 2);
  const persisted = fake.sets.map((set): Cookie => cookie({ name: set.name, session: false, expirationDate: set.expirationDate }));
  const again = fakeStore(persisted);
  assert.equal((await new SessionCookieMirror(again.store, { log: () => {} }).snapshot('stop')).kept, 0);
  assert.equal(again.sets.length, 0);
});

test('the snapshot is not run from a change event: noteChange never touches the store', () => {
  const fake = fakeStore(sessionJar(1));
  const mirror = new SessionCookieMirror(fake.store, { log: () => {} });
  for (let i = 0; i < 50; i += 1) mirror.noteChange(cookie({}), false);
  assert.deepEqual(fake.calls, []);
});

test('only an added or changed session cookie asks for a pass, the copy\'s own events do not', () => {
  let now = 1_000_000;
  const mirror = new SessionCookieMirror(fakeStore([]).store, { log: () => {}, now: () => now });
  assert.equal(mirror.settled(0), false);
  mirror.noteChange(cookie({ session: false, expirationDate: NOW / 1000 }), false);
  mirror.noteChange(cookie({}), true);
  assert.equal(mirror.settled(0), false, 'a persistent cookie or a removal is no work');
  mirror.noteChange(cookie({}), false);
  assert.equal(mirror.settled(5_000), false, 'a burst in progress is left alone');
  now += 5_000;
  assert.equal(mirror.settled(5_000), true);
});

test('the events a pass causes are reported as its own and schedule nothing', async () => {
  const fake = fakeStore(sessionJar(1), { setDelay: () => 20 });
  const mirror = new SessionCookieMirror(fake.store, { log: () => {} });
  const pass = mirror.snapshot('idle');
  assert.equal(mirror.busy, true);
  assert.equal(mirror.noteChange(cookie({ session: false }), false), false);
  await pass;
  assert.equal(mirror.busy, false);
  assert.equal(mirror.noteChange(cookie({}), false), true);
});

test('a session cookie that lands during a pass is copied by the next one; the copy\'s own event is not', async () => {
  const fake = fakeStore(sessionJar(2), { setDelay: () => 20 });
  const mirror = new SessionCookieMirror(fake.store, { log: () => {} });
  const pass = mirror.snapshot('idle');
  await new Promise<void>((resolve) => { setTimeout(resolve, 5); });
  // The mirror's own persistent copy: no work, and no flush scheduled either.
  assert.equal(mirror.noteChange(cookie({ session: false }), false), false);
  await pass;
  assert.equal(mirror.settled(0), false, 'the copy\'s own events leave nothing to do');
  const second = mirror.snapshot('idle');
  assert.equal(mirror.noteChange(cookie({ name: 'late' }), false), false, 'no flush from inside a pass');
  await second;
  assert.equal(mirror.settled(0), true, 'a cookie that arrived after the read is taken by the following pass');
});

test('each set is timed on its own line, without a name, a domain or a value', async () => {
  const lines: string[] = [];
  const fake = fakeStore([cookie({ name: 'sid-name', value: 'hunter2-value' }), cookie({ name: 'other-name' })], { setDelay: () => 3 });
  const mirror = new SessionCookieMirror(fake.store, { log: (line) => lines.push(line), verbose: true });
  await mirror.snapshot('stop');
  const sets = lines.filter((line) => /set #\d+/.test(line));
  assert.equal(sets.length, 2);
  assert.match(sets[0]!, /set #1 kept in \d+ ms/);
  assert.match(sets[1]!, /set #2 kept in \d+ ms/);
  for (const line of lines) assert.ok(!/sid-name|other-name|hunter2-value|example/.test(line), line);
});

test('without the diagnostic mode only a slow set gets its own line', async () => {
  const lines: string[] = [];
  const fake = fakeStore(sessionJar(2), { setDelay: (index) => (index === 1 ? 25 : 0) });
  const mirror = new SessionCookieMirror(fake.store, { log: (line) => lines.push(line), slowMs: 15 });
  await mirror.snapshot('stop');
  const sets = lines.filter((line) => /set #\d+/.test(line));
  assert.equal(sets.length, 1);
  assert.match(sets[0]!, /set #2 kept in \d+ ms/);
});

test('a store that stops answering ends the pass at the deadline and asks for a retry', async () => {
  const lines: string[] = [];
  const fake = fakeStore(sessionJar(3), { hang: new Set(['set']) });
  const mirror = new SessionCookieMirror(fake.store, { log: (line) => lines.push(line), setDeadlineMs: 30 });
  const began = Date.now();
  const result = await mirror.snapshot('stop');
  assert.ok(Date.now() - began < 1_000);
  assert.equal(result.stuck, true);
  assert.equal(fake.sets.length, 1, 'no second set is queued behind a stuck one');
  assert.equal(mirror.settled(0), true, 'the next idle pass retries');
  assert.match(lines.join('\n'), /the store stopped answering/);
});

test('a store that does not answer the read gives up at the deadline', async () => {
  const fake = fakeStore(sessionJar(1), { hang: new Set(['get']) });
  const mirror = new SessionCookieMirror(fake.store, { log: () => {}, snapshotDeadlineMs: 30 });
  const result = await mirror.snapshot('before-quit');
  assert.equal(result.stuck, true);
  assert.equal(fake.sets.length, 0);
  assert.equal(await mirror.probe(30), null);
});

test('a refused set is counted and does not stop the others', async () => {
  const fake = fakeStore(sessionJar(3), { failSet: (index) => index === 1 });
  const mirror = new SessionCookieMirror(fake.store, { log: () => {} });
  const result = await mirror.snapshot('stop');
  assert.deepEqual([result.kept, result.failed, result.stuck], [2, 1, false]);
});

test('a flush that never answers does not hold the caller, and a second one joins it', async () => {
  const lines: string[] = [];
  const fake = fakeStore([], { hang: new Set(['flush']) });
  const mirror = new SessionCookieMirror(fake.store, { log: (line) => lines.push(line), flushDeadlineMs: 30 });
  assert.equal(await mirror.flush('interval'), false);
  assert.equal(await mirror.flush('stop'), false);
  assert.equal(fake.calls.filter((call) => call === 'flush').length, 1, 'one pending flush, not one per call');
  assert.match(lines.join('\n'), /cookie flush \(stop\) failed .*flushStore did not answer within 30 ms/);
});

test('a quick interval flush stays silent, a slow or final one is logged', async () => {
  const lines: string[] = [];
  const mirror = new SessionCookieMirror(fakeStore([]).store, { log: (line) => lines.push(line) });
  await mirror.flush('interval');
  assert.deepEqual(lines, []);
  await mirror.flush('stop');
  assert.equal(lines.length, 1);
});

test('events are counted per second and only a burst is reported', () => {
  const reported: number[] = [];
  const rate = new ChangeRate((count) => reported.push(count), 3);
  for (let i = 0; i < 5; i += 1) rate.note(10_100 + i);
  for (let i = 0; i < 2; i += 1) rate.note(11_100 + i);
  for (let i = 0; i < 4; i += 1) rate.note(12_900 + i);
  assert.deepEqual(reported, [5], 'the quiet second is not reported');
  rate.drain();
  assert.deepEqual(reported, [5, 4]);
});

test('withDeadline settles with the work when it is quicker, and rejects with a timeout when it is not', async () => {
  assert.equal(await withDeadline(Promise.resolve(7), 50, 'x'), 7);
  await assert.rejects(withDeadline(new Promise(() => {}), 20, 'the store'), (error: unknown) => error instanceof CookieStoreTimeout);
  await assert.rejects(withDeadline(Promise.reject(new Error('boom')), 50, 'x'), /boom/);
});
