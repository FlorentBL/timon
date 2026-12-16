import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySecretOpeningResolution,
  openSecretTo,
  parseSecretOpening,
  parseSecretOpeningResolution,
} from './secret-openings';

const PAYLOAD = {
  id: 'card-1', secretId: 'sec-1', missionId: 'm-1', agent: 'acme.coder', name: 'ACME_TOKEN',
  project: 'acme', status: 'pending', createdAt: 5, resolvedAt: null,
};

test('the card is read from the event, with or without a project', () => {
  const view = parseSecretOpening(PAYLOAD)!;
  assert.deepEqual([view.name, view.agent, view.project, view.status], ['ACME_TOKEN', 'acme.coder', 'acme', 'pending']);
  assert.equal(parseSecretOpening({ ...PAYLOAD, project: null })!.project, null);
});

test('a forged or malformed card is refused, never drawn', () => {
  assert.equal(parseSecretOpening(null), null);
  assert.equal(parseSecretOpening({ ...PAYLOAD, name: 'lower' }), null);
  assert.equal(parseSecretOpening({ ...PAYLOAD, agent: 'a\u0000b' }), null);
  assert.equal(parseSecretOpening({ ...PAYLOAD, secretId: '' }), null);
});

test('a resolution is final: a replayed event never sends a closed card back to pending', () => {
  const view = parseSecretOpening(PAYLOAD)!;
  const resolution = parseSecretOpeningResolution({ id: 'card-1', status: 'opened', resolvedAt: 9 })!;
  const closed = applySecretOpeningResolution(view, resolution);
  assert.equal(closed.status, 'opened');
  assert.equal(applySecretOpeningResolution(closed, { id: 'card-1', status: 'deleted', resolvedAt: 10 }).status, 'opened');
  assert.equal(applySecretOpeningResolution(view, { id: 'other', status: 'deleted', resolvedAt: 10 }).status, 'pending');
  assert.equal(parseSecretOpeningResolution({ id: 'card-1', status: 'pending' }), null);
});

test('opening posts the mission and the target to the proxy, nothing in the URL but the id', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ ok: true });
  }) as typeof fetch;
  try {
    const out = await openSecretTo(parseSecretOpening(PAYLOAD)!, 'project');
    assert.deepEqual(out, { ok: true });
    assert.equal(calls[0]!.url, '/api/ui/secrets/sec-1/open');
    assert.equal(calls[0]!.init.method, 'POST');
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { missionId: 'm-1', to: 'project' });
  } finally { globalThis.fetch = original; }
});

test('a refusal keeps its body for the translated message', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ error: 'x', code: 'secret_open_session_required' }, { status: 403 })) as typeof fetch;
  try {
    const out = await openSecretTo(parseSecretOpening(PAYLOAD)!, 'agent');
    assert.equal(out.ok, false);
    if (!out.ok) assert.deepEqual([out.status, (out.body as { code: string }).code], [403, 'secret_open_session_required']);
  } finally { globalThis.fetch = original; }
});
