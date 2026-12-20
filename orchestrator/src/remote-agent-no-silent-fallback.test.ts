/**
 * An agent that runs on another machine (a Hermes gateway) is never replaced
 * in silence by a local backend (issue #598). The gateway's own upstream
 * failed — its login had expired and its run ended on "HTTP 429 … no Claude
 * subscription login found" — and Timon read that sentence as a quota of its
 * own: the whole backend was sidelined and the conversation moved onto a local
 * model, still shown under the remote agent's name.
 *
 * Two guards: the text of a remote run's failure is not a quota, and the
 * automatic levels of the fallback never move a remote agent (a fallback
 * someone declared still does).
 */
import './test-home.js';
import '../tests/helpers/unfenced.js';
import '../tests/helpers/paid-license.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_FALLBACK_ENABLED = '1';
process.env.TIMON_FALLBACK_BACKEND = 'codex';
process.env.TIMON_FALLBACK_MODEL = '';

const { spawnAgent, upsertAgent, sendToAgent, killAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');
const { invalidateSettingsCache } = await import('./settings.js');
const { fallbackFor, clearBackendCooldown } = await import('./backend-fallback.js');
const { mountOfficialProviders, stubCliBinaries, stubCodexSignIn } = await import('../tests/helpers/official-providers.js');
const { memoryDialect } = await import('../tests/helpers/example-dialects.js') as {
  memoryDialect: import('./backends/types.js').RemoteDialect;
};
type Driver = ReturnType<typeof memoryDialect.openSession>;

// A fallback goes only to a CLI that is on this host and signed in: stand-ins.
await stubCliBinaries('claude', 'codex');
await stubCodexSignIn();
await mountOfficialProviders();
invalidateSettingsCache();

const OWNER = 'remote-no-fallback-test';
const PROFILE = 'remote-no-fallback';
/** What the Hermes gateway reported in the issue: the remote's own login, not a quota of Timon's. */
const REMOTE_FAILURE = 'The Hermes run failed: HTTP 429 … no Claude subscription login found';

/** A remote agent whose every turn ends on that failure. */
const failingDialect: typeof memoryDialect = {
  ...memoryDialect,
  id: PROFILE,
  openSession: (args): Driver => {
    const inner = memoryDialect.openSession(args);
    return {
      get info() { return inner.info; },
      start: () => inner.start(),
      prompt: async () => {
        args.host.emit({
          type: 'result',
          payload: { type: 'result', subtype: 'error', is_error: true, error: REMOTE_FAILURE, stop_reason: 'error', total_cost_usd: 0 },
        });
        return { stopReason: 'error' };
      },
      cancel: () => inner.cancel(),
      close: () => inner.close(),
    };
  },
};
const disposers = [
  registerDialect(OWNER, PROFILE, failingDialect),
  registerProfile(OWNER, { id: PROFILE, dialect: PROFILE, label: PROFILE, defaultModel: null, models: [], env: {} }),
];
after(() => { for (const dispose of disposers.reverse()) dispose(); });

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('the failure of a remote run stays in the thread: no quota, no cooldown, no backend switch', async () => {
  clearBackendCooldown(PROFILE);
  clearBackendCooldown('claude');
  upsertAgent({
    name: 'remote-no-fallback-agent',
    system_prompt: 'A remote agent.',
    config: { backend: PROFILE, cwd: tmpdir(), skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
  const id = await spawnAgent('remote-no-fallback-agent', 'hello');
  const failures = () => dbApi.listEvents(id).filter((e) => e.type === 'result');
  await until(() => failures().length === 1, 'the failed turn');
  // The chat-level fallback waits for the turn to end; give it room to (wrongly) act.
  await new Promise((resolve) => setTimeout(resolve, 150));

  assert.match(String(JSON.parse(failures()[0]!.payload).error), /no Claude subscription login found/, 'the reason is shown');
  assert.equal(dbApi.getBackendCooldown(PROFILE), undefined, 'the remote backend is not sidelined for everyone');
  const mission = dbApi.getMission(id)!;
  assert.equal(mission.backend_override, null, 'the conversation stays on its own backend');
  assert.equal(mission.status, 'running');
  assert.equal(mission.interrupted_reason, null, 'a remote failure is not a quota stop');
  assert.equal(dbApi.listEvents(id).filter((e) => e.type === 'backend_switch').length, 0);

  // The next message still goes to the same agent.
  assert.equal(await sendToAgent(id, 'try again'), 'delivered');
  await until(() => failures().length === 2, 'the second failed turn');
  assert.equal(dbApi.getMission(id)!.backend_override, null);
  killAgent(id, { source: 'test' });
});

test('the automatic levels never move a remote agent; a declared fallback still does', () => {
  const seriesId = randomUUID();
  assert.ok(fallbackFor('claude', { seriesId, scope: 'orchestrator' }), 'a local backend still moves');
  assert.equal(fallbackFor(PROFILE, { seriesId, scope: 'orchestrator' }), null);
  assert.equal(fallbackFor(PROFILE, { seriesId, scope: 'code' }), null);

  dbApi.setSeriesFallback(seriesId, 'orchestrator', 'codex', 'gpt-6.1-sol');
  assert.deepEqual(fallbackFor(PROFILE, { seriesId, scope: 'orchestrator' }), { backend: 'codex', model: 'gpt-6.1-sol' });
  assert.deepEqual(
    fallbackFor(PROFILE, { seriesId: randomUUID(), scope: 'code' }, { backend: 'codex', model: 'gpt-6.1-sol' }),
    { backend: 'codex', model: 'gpt-6.1-sol' },
  );
});
