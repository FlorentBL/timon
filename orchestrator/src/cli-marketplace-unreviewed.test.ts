/**
 * `timon plugin install` and a plugin no person reviewed (`community`): the
 * sheet says it is unverified, and a sensitive permission it asks for is
 * accepted in so many words — `--accept-unreviewed` next to `--yes`, or a
 * second answer at the terminal. `official` and `verified` are asked once, as
 * before. The daemon is a fake `io`: what matters is what the CLI sends.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { cmdPluginCatalog, unreviewedRisk } = await import('../bin/cli-marketplace.mjs');

type Trust = 'official' | 'verified' | 'community';
type Call = { method: string; path: string; body: unknown };

function staged(trust: Trust, sensitive: string[]) {
  return {
    preview: { token: 'a'.repeat(48), label: 'Shell helper', pkg: 'shell-helper', installable: true, installed: null },
    catalog: {
      id: 'shell-helper', version: '1.0.0', channel: 'stable', publisher: 'acme', trust,
      permissions: ['usage:read', ...sensitive], sensitive, checks: [{ check: 'review', reviewed: trust !== 'community' }],
    },
    children: [],
  };
}

async function run(argv: string[], answer: { trust: Trust; sensitive: string[] }, replies: boolean[] = []) {
  const calls: Call[] = [];
  const questions: string[] = [];
  let out = '';
  let err = '';
  let code: number | null = null;
  const io = {
    api: 'http://127.0.0.1:1',
    httpRaw: async (method: string, path: string, body: unknown) => {
      calls.push({ method, path, body });
      if (path === '/api/marketplace/install') return { ok: true, status: 201, body: staged(answer.trust, answer.sensitive) };
      if (path === '/api/plugins/-/install/confirm') return { ok: true, status: 200, body: { ok: true, id: 'shell-helper', version: '1.0.0', refused: null } };
      return { ok: true, status: 200, body: {} };
    },
    confirm: async (question: string) => { questions.push(question); return replies.shift() ?? false; },
    out: (text: string) => { out += text; },
    err: (text: string) => { err += text; },
    exit: (value: number) => { code = value; },
  };
  await cmdPluginCatalog('install', argv, io);
  const confirms = calls.filter((call) => call.path === '/api/plugins/-/install/confirm').map((call) => call.body as Record<string, unknown>);
  const discards = calls.filter((call) => call.method === 'DELETE').length;
  return { out, err, code, questions, confirms, discards };
}

test('a community plugin with a sensitive permission: --yes alone installs nothing', async () => {
  const r = await run(['shell-helper', '--yes'], { trust: 'community', sensitive: ['host:exec'] });
  assert.equal(r.code, 1);
  assert.match(r.out, /UNVERIFIED: checked automatically and signed by Timon, but no person at Timon reviewed its code/);
  assert.match(r.out, /UNREVIEWED SENSITIVE PERMISSIONS: host:exec/);
  assert.match(r.err, /--accept-unreviewed/);
  assert.deepEqual(r.confirms, []);
  assert.equal(r.discards, 1, 'the staged preview is dropped');
});

test('--yes --accept-unreviewed installs it, telling the daemon the permissions were acknowledged', async () => {
  const r = await run(['shell-helper', '--yes', '--accept-unreviewed'], { trust: 'community', sensitive: ['host:exec'] });
  assert.equal(r.code, null);
  assert.deepEqual(r.questions, []);
  assert.deepEqual(r.confirms, [{ token: 'a'.repeat(48), confirm: true, acknowledgeUnreviewed: true }]);
});

test('at the terminal, a second answer accepts the unreviewed permissions', async () => {
  const declined = await run(['shell-helper'], { trust: 'community', sensitive: ['host:exec'] }, [true, false]);
  assert.equal(declined.questions.length, 2);
  assert.match(declined.questions[1] ?? '', /No person reviewed this plugin, and it asks for host:exec/);
  assert.deepEqual(declined.confirms, []);
  assert.equal(declined.code, 1);

  const accepted = await run(['shell-helper'], { trust: 'community', sensitive: ['host:exec'] }, [true, true]);
  assert.deepEqual(accepted.confirms, [{ token: 'a'.repeat(48), confirm: true, acknowledgeUnreviewed: true }]);
});

test('a community plugin without a sensitive permission: warned, asked once', async () => {
  const r = await run(['shell-helper', '--yes'], { trust: 'community', sensitive: [] });
  assert.match(r.out, /UNVERIFIED/);
  assert.doesNotMatch(r.out, /UNREVIEWED SENSITIVE/);
  assert.deepEqual(r.confirms, [{ token: 'a'.repeat(48), confirm: true }]);
});

for (const trust of ['official', 'verified'] as const) {
  test(`a ${trust} plugin with a sensitive permission: no unverified warning, --yes is enough`, async () => {
    const r = await run(['shell-helper', '--yes'], { trust, sensitive: ['host:exec'] });
    assert.doesNotMatch(r.out, /UNVERIFIED|UNREVIEWED/);
    assert.deepEqual(r.confirms, [{ token: 'a'.repeat(48), confirm: true }]);
  });
}

test('a bundle\'s community child counts: its sensitive permissions are listed once', () => {
  const root = staged('verified', ['host:exec']);
  const child = { id: 'child-one', state: 'staged', preview: {}, catalog: { trust: 'community', sensitive: ['agents:write', 'host:exec'] } };
  const other = { id: 'child-two', state: 'staged', preview: {}, catalog: { trust: 'community', sensitive: ['host:exec'] } };
  assert.deepEqual(unreviewedRisk({ ...root, children: [child, other] }), { unreviewed: true, sensitive: ['agents:write', 'host:exec'] });
  assert.deepEqual(unreviewedRisk(root), { unreviewed: false, sensitive: [] });
});
