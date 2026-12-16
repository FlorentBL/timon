import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidateOrigins, findTimon, isHello } from '../src/discovery.js';
import { normalizeBaseUrl } from '../src/pairing.js';

const PORTS = [...Array.from({ length: 21 }, (_, i) => 3000 + i), ...Array.from({ length: 21 }, (_, i) => 3100 + i)];
const defaults = PORTS.map((p) => `http://127.0.0.1:${p}`);

test('the candidates are the configured address first, then ports 3000-3020 and 3100-3120, without repeats', () => {
  assert.deepEqual(candidateOrigins(undefined, normalizeBaseUrl), defaults);
  assert.deepEqual(candidateOrigins('localhost:4000', normalizeBaseUrl), ['http://localhost:4000', ...defaults]);
  assert.deepEqual(candidateOrigins('127.0.0.1:3000', normalizeBaseUrl), defaults);
});

test('an address that is not loopback is never probed', () => {
  assert.deepEqual(candidateOrigins('http://evil.example', normalizeBaseUrl), defaults);
});

test('only an answer that names Timon counts', () => {
  assert.equal(isHello({ product: 'timon', pairing: true }), true);
  assert.equal(isHello({ product: 'other', pairing: true }), false);
  assert.equal(isHello({ product: 'timon' }), false);
  assert.equal(isHello({ product: 'timon', pairing: false }), false, 'the web app relaying to its daemon');
  assert.equal(isHello(null), false);
});

test('findTimon returns the first candidate that answers, ignoring closed ports and look-alikes', async () => {
  const answers = {
    'http://127.0.0.1:3000': () => { throw new Error('connection refused'); },
    'http://127.0.0.1:3100': () => ({ ok: true, json: async () => ({ product: 'timon', pairing: true }) }),
  };
  const fetchImpl = async (url) => answers[url.replace('/api/chrome-extension/hello', '')]();
  assert.equal(await findTimon(['http://127.0.0.1:3000', 'http://127.0.0.1:3100'], { fetchImpl }), 'http://127.0.0.1:3100');
  const another = async () => ({ ok: true, json: async () => ({ product: 'nginx' }) });
  assert.equal(await findTimon(['http://127.0.0.1:3000'], { fetchImpl: another }), null);
  const refused = async () => { throw new Error('refused'); };
  assert.equal(await findTimon(['http://127.0.0.1:3000'], { fetchImpl: refused }), null);
  const notOk = async () => ({ ok: false, json: async () => ({}) });
  assert.equal(await findTimon(['http://127.0.0.1:3000'], { fetchImpl: notOk }), null);
});

test('the web app answering through its relay is skipped for the daemon behind it', async () => {
  const answers = {
    'http://127.0.0.1:3100': { product: 'timon', pairing: false },
    'http://127.0.0.1:4000': { product: 'timon', pairing: true },
  };
  const fetchImpl = async (url) => ({ ok: true, json: async () => answers[url.replace('/api/chrome-extension/hello', '')] });
  assert.equal(await findTimon(['http://127.0.0.1:3100', 'http://127.0.0.1:4000'], { fetchImpl }), 'http://127.0.0.1:4000');
  assert.equal(await findTimon(['http://127.0.0.1:3100'], { fetchImpl }), null);
});

test('with two answers, the order of the candidates decides', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ product: 'timon', pairing: true }) });
  assert.equal(await findTimon(['http://127.0.0.1:3100', 'http://127.0.0.1:3000'], { fetchImpl }), 'http://127.0.0.1:3100');
});

// A fake daemon set: only the listed ports answer, after `delay` ms; every other port refuses at once.
const daemons = (ports, delay = 0) => async (url) => {
  const port = Number(new URL(url).port);
  if (!ports.includes(port)) throw new Error('connection refused');
  if (delay) await new Promise((r) => setTimeout(r, delay));
  return { ok: true, json: async () => ({ product: 'timon', pairing: true }) };
};

test('a daemon on 3001 is found', async () => {
  const found = await findTimon(candidateOrigins(undefined, normalizeBaseUrl), { fetchImpl: daemons([3001]) });
  assert.equal(found, 'http://127.0.0.1:3001');
});

test('a daemon on 3010 and a web app side on 3110 are found, the lowest port first', async () => {
  const found = await findTimon(candidateOrigins(undefined, normalizeBaseUrl), { fetchImpl: daemons([3110, 3010]) });
  assert.equal(found, 'http://127.0.0.1:3010');
});

test('nothing listening gives null', async () => {
  assert.equal(await findTimon(candidateOrigins(undefined, normalizeBaseUrl), { fetchImpl: daemons([]) }), null);
});

test('the configured address wins over a default port, even when it answers last', async () => {
  const fetchImpl = async (url) => {
    if (url.startsWith('http://localhost:4000')) await new Promise((r) => setTimeout(r, 60));
    return { ok: true, json: async () => ({ product: 'timon', pairing: true }) };
  };
  assert.equal(await findTimon(candidateOrigins('localhost:4000', normalizeBaseUrl), { fetchImpl }), 'http://localhost:4000');
});

test('a slower port with more priority still beats a faster one', async () => {
  const fetchImpl = async (url) => {
    if (url.includes(':3001')) await new Promise((r) => setTimeout(r, 80));
    return { ok: true, json: async () => ({ product: 'timon', pairing: true }) };
  };
  assert.equal(await findTimon(['http://127.0.0.1:3001', 'http://127.0.0.1:3010'], { fetchImpl }), 'http://127.0.0.1:3001');
});

test('it answers as soon as the first answer is known, without waiting for hanging ports', async () => {
  // Port 3000 hangs until its abort signal fires, like a firewalled one; 3001 answers at once. The result must wait for the
  // higher-priority port to fail, and for nothing else. Ordering of events, not wall-clock time, so a loaded runner cannot flake.
  const events = [];
  const fetchImpl = (url, { signal }) => (url.includes(':3001')
    ? Promise.resolve({ ok: true, json: async () => ({ product: 'timon', pairing: true }) })
    : new Promise((_, reject) => signal.addEventListener('abort', () => { events.push('aborted 3000'); reject(new Error('timeout')); })));
  // AbortSignal.timeout's timer is unref'd and the fake fetch only settles on abort: hold a ref'd timer so Node 22 keeps waiting.
  const keepAlive = setInterval(() => {}, 1000);
  let found;
  try {
    found = await findTimon(['http://127.0.0.1:3000', 'http://127.0.0.1:3001'], { fetchImpl, timeoutMs: 20 });
  } finally {
    clearInterval(keepAlive);
  }
  events.push('resolved');
  assert.equal(found, 'http://127.0.0.1:3001');
  assert.deepEqual(events, ['aborted 3000', 'resolved'], 'waits for the higher-priority port to fail before answering');
});

test('when nothing answers, the whole search lasts one timeout, not one per port', async () => {
  // Every probe hangs until its own abort. The search is bounded by one timeout only if every probe is started up front, in
  // parallel: count the probes in flight before any of them is aborted, instead of measuring elapsed time.
  const candidates = candidateOrigins(undefined, normalizeBaseUrl);
  let started = 0;
  let abortedBeforeAllStarted = 0;
  const fetchImpl = (url, { signal }) => new Promise((_, reject) => {
    started++;
    signal.addEventListener('abort', () => {
      if (started < candidates.length) abortedBeforeAllStarted++;
      reject(new Error('timeout'));
    });
  });
  const search = findTimon(candidates, { fetchImpl, timeoutMs: 20 });
  assert.equal(started, candidates.length, 'every port is probed at once, none waits for the previous one');
  // AbortSignal.timeout's timer is unref'd and the fake fetch only settles on abort: hold a ref'd timer so Node 22 keeps waiting.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    assert.equal(await search, null);
  } finally {
    clearInterval(keepAlive);
  }
  assert.equal(abortedBeforeAllStarted, 0);
});
