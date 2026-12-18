/**
 * `AcpAgentSpec.sessionModes`: the provider's table from Timon's permission modes to the agent's own session
 * modes, end to end through `defineProvider(...).codec.openSession` over in-memory pipes. The agent is an
 * invented one (`acme`): the table is the provider's data, the driver names no vendor.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-acp-modes-'));
process.env.TIMON_HOME = TMP_HOME;
process.on('exit', () => rmSync(TMP_HOME, { recursive: true, force: true }));

const { defineProvider } = await import('./provider.js');
const { createAcpReplayPeer } = await import('../../../../packages/provider-testing/src/acp-checks.js');
type Spec = Parameters<typeof defineProvider>[1];
type Step = import('../../../../packages/provider-testing/src/acp-checks.js').AcpScriptStep;

const services = { mcp: async () => ({ servers: [] }) } as unknown as Parameters<typeof defineProvider>[0];
const BASE: Spec = { id: 'acme', args: ['acp'], binary: { names: ['acme-agent'] } };
const TABLE = { plan: 'read-only', default: 'ask', acceptEdits: 'edit' } as const;

const INIT: Step = { on: 'initialize', reply: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } };
const MODES = { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'read-only', name: 'Read only' }, { id: 'edit', name: 'Edit' }] };

/** Opens a session of `spec` for an agent whose `permission_mode` is `mode`; returns the `session/set_mode` calls. */
async function open(spec: Spec, mode: string | undefined, announced: boolean): Promise<unknown[]> {
  const peer = createAcpReplayPeer([
    INIT,
    { on: 'session/new', reply: { sessionId: 's-1', ...(announced ? { modes: MODES } : {}) } },
    { on: 'session/set_mode', reply: {} },
  ]);
  const definition = defineProvider(services, spec);
  assert.equal(definition.codec.kind, 'driver');
  if (definition.codec.kind !== 'driver') return [];
  const spawn = {
    agentName: 'acme', systemPrompt: '', message: 'hi', resumeSession: null, missionId: `m-${Math.random()}`,
    cfg: { cwd: TMP_HOME, ...(mode !== undefined ? { permission_mode: mode } : {}) },
  } as never;
  const driver = definition.codec.openSession({
    io: peer.io, spawn, host: { emit: () => undefined, requestPermission: async () => ({ allow: false }) }, profileId: 'acme',
  });
  try {
    await driver.start();
    return peer.received.filter((m) => m.method === 'session/set_mode').map((m) => m.params);
  } finally {
    driver.close();
    peer.close();
  }
}

test('the permission mode selects the agent mode the table maps it to', async () => {
  const spec = { ...BASE, sessionModes: TABLE };
  assert.deepEqual(await open(spec, 'plan', true), [{ sessionId: 's-1', modeId: 'read-only' }]);
  assert.deepEqual(await open(spec, 'acceptEdits', true), [{ sessionId: 's-1', modeId: 'edit' }]);
});

test('a sandbox name counts as the mode it means', async () => {
  assert.deepEqual(await open({ ...BASE, sessionModes: TABLE }, 'read-only', true), [{ sessionId: 's-1', modeId: 'read-only' }]);
});

test('nothing is sent when the agent announces no modes, the table maps nothing, or there is no table', async () => {
  assert.deepEqual(await open({ ...BASE, sessionModes: TABLE }, 'plan', false), [], 'no modes announced');
  assert.deepEqual(await open({ ...BASE, sessionModes: TABLE }, 'bypassPermissions', true), [], 'a mode the table leaves out');
  assert.deepEqual(await open({ ...BASE, sessionModes: TABLE }, undefined, true), [], 'no permission mode set');
  assert.deepEqual(await open({ ...BASE, sessionModes: TABLE }, 'default', true), [], 'the mode the session already runs');
  assert.deepEqual(await open(BASE, 'plan', true), [], 'a provider that declares no table');
});

test('a table that names an unknown permission mode or an empty agent mode is refused at definition', () => {
  assert.throws(() => defineProvider(services, { ...BASE, sessionModes: { readonly: 'plan' } as never }), /unknown permission mode "readonly"/);
  assert.throws(() => defineProvider(services, { ...BASE, sessionModes: { plan: ' ' } }), /sessionModes\.plan/);
  assert.throws(() => defineProvider(services, { ...BASE, sessionModes: ['plan'] as never }), /must map permission modes/);
  assert.throws(() => defineProvider(services, { ...BASE, sessionModes: { plan: [] } }), /sessionModes\.plan/, 'an empty list');
  assert.throws(() => defineProvider(services, { ...BASE, sessionModes: { plan: ['plan', ' '] } }), /sessionModes\.plan/, 'a blank id in a list');
  assert.throws(() => defineProvider(services, { ...BASE, sessionModes: { plan: [1] as never } }), /sessionModes\.plan/, 'a list of non-strings');
  assert.doesNotThrow(() => defineProvider(services, { ...BASE, sessionModes: TABLE }));
  assert.doesNotThrow(() => defineProvider(services, { ...BASE, sessionModes: { plan: ['plan', 'ask'] } }));
});

test('a list selects the first id the agent announces, in the provider\'s order', async () => {
  // `MODES` announces ask (current), read-only and edit: `plan` is skipped, `read-only` is the first announced.
  assert.deepEqual(await open({ ...BASE, sessionModes: { plan: ['plan', 'read-only', 'edit'] } }, 'plan', true),
    [{ sessionId: 's-1', modeId: 'read-only' }]);
  assert.deepEqual(await open({ ...BASE, sessionModes: { acceptEdits: ['edit', 'read-only'] } }, 'acceptEdits', true),
    [{ sessionId: 's-1', modeId: 'edit' }], 'the first one wins even when a later one is announced too');
});

test('a list whose first announced id is the current mode, or that names none the agent announced, sends nothing', async () => {
  assert.deepEqual(await open({ ...BASE, sessionModes: { bypassPermissions: ['yolo', 'ask', 'edit'] } }, 'bypassPermissions', true), [],
    'ask is the first announced and the session already runs it');
  assert.deepEqual(await open({ ...BASE, sessionModes: { plan: ['plan', 'readonly'] } }, 'plan', true), [], 'none announced');
});

/* ── A level changed mid-mission (TODO #1291): the session follows it before its next turn, in the same process. */

const { acpSessionModeStatus, setAcpPermissionModeSource } = await import('./live-session-modes.js');

/** The mission's stored level, as the daemon's source reads it. */
const stored = new Map<string, string>();
setAcpPermissionModeSource((missionId) => stored.get(missionId) ?? null);

const PROMPT: Step = { on: 'session/prompt', reply: { stopReason: 'end_turn' } };

type Peer = ReturnType<typeof createAcpReplayPeer>;
type Io = Peer['io'];

/**
 * The peer's output, with the agent's answer to its first `session/set_mode` held back until `release`:
 * the daemon waits on that switch for as long as the test needs. `held` resolves once the answer is held.
 */
function holdFirstSetMode(peer: Peer): { io: Io; held: Promise<void>; release: () => void } {
  const out = new PassThrough();
  let buffer = '';
  let line: string | null = null;
  let heldNow!: () => void;
  const held = new Promise<void>((resolve) => { heldNow = resolve; });
  peer.io.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
      const next = buffer.slice(0, newline + 1);
      buffer = buffer.slice(newline + 1);
      const message = JSON.parse(next) as Record<string, unknown>;
      const setMode = peer.received.find((m) => m.method === 'session/set_mode');
      if (line === null && setMode && message.method === undefined && message.id === setMode.id) {
        line = next;
        heldNow();
        continue;
      }
      out.write(next);
    }
  });
  return { io: { stdin: peer.io.stdin, stdout: out }, held, release: () => { if (line !== null) out.write(line); } };
}

/** A started session of `spec` at `mode`, on a peer that plays `steps` after `session/new`. */
async function live(spec: Spec, mode: string, announced: boolean, steps: Step[], wrap?: (peer: Peer) => Io) {
  const peer = createAcpReplayPeer([
    INIT,
    { on: 'session/new', reply: { sessionId: 's-1', ...(announced ? { modes: MODES } : {}) } },
    ...steps,
  ]);
  const definition = defineProvider(services, spec);
  if (definition.codec.kind !== 'driver') throw new Error('not a driver');
  const missionId = `m-${Math.random()}`;
  const driver = definition.codec.openSession({
    io: wrap ? wrap(peer) : peer.io,
    spawn: { agentName: 'acme', systemPrompt: '', message: 'hi', resumeSession: null, missionId, cfg: { cwd: TMP_HOME, permission_mode: mode } } as never,
    host: { emit: () => undefined, requestPermission: async () => ({ allow: false }) },
    profileId: 'acme',
  });
  await driver.start();
  const calls = (method: string) => peer.received.filter((m) => m.method === method);
  const done = () => { definition.lifecycle?.dispose?.(missionId); driver.close(); peer.close(); };
  return { driver, missionId, calls, done };
}

test('a level changed between two turns selects its agent mode before the next prompt, without a new session', async () => {
  const s = await live({ ...BASE, sessionModes: TABLE }, 'default', true, [{ on: 'session/set_mode', reply: {} }, PROMPT, PROMPT]);
  try {
    assert.equal(acpSessionModeStatus(s.missionId, 'default')?.status, 'applied');
    assert.deepEqual(acpSessionModeStatus(s.missionId, null)?.reachable, ['plan', 'default', 'acceptEdits'],
      'the levels the table maps to a mode the agent announced');
    stored.set(s.missionId, 'acceptEdits');
    assert.equal(acpSessionModeStatus(s.missionId, 'acceptEdits')?.status, 'pending', 'asked, not selected yet');
    await s.driver.prompt('next');
    assert.deepEqual(s.calls('session/set_mode').map((m) => m.params), [{ sessionId: 's-1', modeId: 'edit' }]);
    const order = s.calls('session/set_mode').concat(s.calls('session/prompt')).map((m) => m.id as number);
    assert.ok(order[0]! < order[1]!, 'the mode is selected before the prompt');
    assert.equal(s.calls('session/new').length, 1, 'the same session');
    assert.deepEqual(acpSessionModeStatus(s.missionId, 'acceptEdits'), { reachable: ['plan', 'default', 'acceptEdits'], agentMode: 'edit', status: 'applied' });
    await s.driver.prompt('again');
    assert.equal(s.calls('session/set_mode').length, 1, 'an unchanged level sends nothing');
  } finally {
    stored.clear();
    s.done();
  }
  assert.equal(acpSessionModeStatus(s.missionId, null), null, 'forgotten when the mission lets go of its backend');
});

test('a level changed again while the agent answers a switch is selected too, before the prompt', async () => {
  let gate!: ReturnType<typeof holdFirstSetMode>;
  const s = await live({ ...BASE, sessionModes: TABLE }, 'default', true,
    [{ on: 'session/set_mode', reply: {} }, { on: 'session/set_mode', reply: {} }, PROMPT],
    (peer) => { gate = holdFirstSetMode(peer); return gate.io; });
  try {
    stored.set(s.missionId, 'plan');
    const turn = s.driver.prompt('next');
    await gate.held;
    stored.set(s.missionId, 'acceptEdits');
    gate.release();
    assert.deepEqual(await turn, { stopReason: 'end_turn' });
    assert.deepEqual(s.calls('session/set_mode').map((m) => m.params),
      [{ sessionId: 's-1', modeId: 'read-only' }, { sessionId: 's-1', modeId: 'edit' }],
      'the latest level is selected after the one it replaced');
    const [first, second] = s.calls('session/set_mode').map((m) => m.id as number);
    const prompts = s.calls('session/prompt').map((m) => m.id as number);
    assert.equal(prompts.length, 1);
    assert.ok(first! < second! && second! < prompts[0]!, 'the prompt goes out only after the second switch');
    assert.deepEqual(acpSessionModeStatus(s.missionId, 'acceptEdits'), { reachable: ['plan', 'default', 'acceptEdits'], agentMode: 'edit', status: 'applied' });
  } finally {
    stored.clear();
    s.done();
  }
});

test('a stop asked while the mode is being selected cancels the turn before its prompt', async () => {
  const s = await live({ ...BASE, sessionModes: TABLE }, 'default', true, [{ on: 'session/set_mode', reply: {} }, PROMPT]);
  try {
    stored.set(s.missionId, 'plan');
    const turn = s.driver.prompt('next');
    assert.equal(await s.driver.setModel!('b'), false, 'the turn counts as running while its mode is selected');
    await s.driver.cancel();
    assert.deepEqual(await turn, { stopReason: 'cancelled' });
    assert.equal(s.calls('session/prompt').length, 0, 'no prompt went out');
    assert.equal(acpSessionModeStatus(s.missionId, 'plan')?.status, 'applied', 'the mode it selected still holds');
  } finally {
    stored.clear();
    s.done();
  }
});

test('a mode the agent refuses is reported, and the session keeps the one it runs', async () => {
  const s = await live({ ...BASE, sessionModes: TABLE }, 'default', true, [
    { on: 'session/set_mode', error: { code: -32602, message: 'mode locked' } }, PROMPT,
  ]);
  try {
    stored.set(s.missionId, 'plan');
    await s.driver.prompt('next');
    assert.deepEqual(acpSessionModeStatus(s.missionId, 'plan'), { reachable: ['plan', 'default', 'acceptEdits'], agentMode: 'ask', status: 'refused' });
    assert.equal(s.calls('session/prompt').length, 1, 'the turn still runs');
  } finally {
    stored.clear();
    s.done();
  }
});

test('an agent that announces no modes is never switched, and no level is said to reach it', async () => {
  const s = await live({ ...BASE, sessionModes: TABLE }, 'default', false, [PROMPT]);
  try {
    assert.equal(acpSessionModeStatus(s.missionId, null), null);
    stored.set(s.missionId, 'plan');
    await s.driver.prompt('next');
    assert.equal(s.calls('session/set_mode').length, 0);
  } finally {
    stored.clear();
    s.done();
  }
  const noTable = await live(BASE, 'default', true, [PROMPT]);
  try {
    stored.set(noTable.missionId, 'plan');
    await noTable.driver.prompt('next');
    assert.equal(noTable.calls('session/set_mode').length, 0, 'a provider without a table never follows a level');
    assert.equal(acpSessionModeStatus(noTable.missionId, null), null);
  } finally {
    stored.clear();
    noTable.done();
  }
});

/** Sessions of one provider for one mission, opened one after the other as the runner does on a relaunch. */
function mission(spec: Spec) {
  const definition = defineProvider(services, spec);
  if (definition.codec.kind !== 'driver') throw new Error('not a driver');
  const codec = definition.codec;
  const missionId = `m-${Math.random()}`;
  const openOne = (announced: boolean, steps: Step[]) => {
    const peer = createAcpReplayPeer([
      INIT, { on: 'session/new', reply: { sessionId: 's-1', ...(announced ? { modes: MODES } : {}) } }, ...steps,
    ]);
    const driver = codec.openSession({
      io: peer.io,
      spawn: { agentName: 'acme', systemPrompt: '', message: 'hi', resumeSession: null, missionId, cfg: { cwd: TMP_HOME, permission_mode: 'default' } } as never,
      host: { emit: () => undefined, requestPermission: async () => ({ allow: false }) },
      profileId: 'acme',
    });
    const calls = (method: string) => peer.received.filter((m) => m.method === method);
    return { driver, peer, calls, end: () => { driver.close(); peer.close(); } };
  };
  return { missionId, openOne, dispose: () => definition.lifecycle?.dispose?.(missionId) };
}

test('a session that closes on its own takes its modes with it, and the next one never offers them', async () => {
  const m = mission({ ...BASE, sessionModes: TABLE });
  const first = m.openOne(true, [PROMPT]);
  await first.driver.start();
  assert.notEqual(acpSessionModeStatus(m.missionId, null), null, 'the first session announced its modes');
  // The agent exits: the runner closes the driver, the mission keeps its backend.
  first.end();
  try {
    assert.equal(acpSessionModeStatus(m.missionId, null), null, 'nothing is offered once the session is gone');
    assert.equal(acpSessionModeStatus(m.missionId, 'plan'), null, 'no level is said to reach a closed session');

    const second = m.openOne(false, [PROMPT]);
    try {
      await second.driver.start();
      assert.equal(acpSessionModeStatus(m.missionId, null), null, 'an agent that announces nothing offers nothing');
      stored.set(m.missionId, 'plan');
      await second.driver.prompt('next');
      assert.equal(second.calls('session/set_mode').length, 0, 'no mode of the earlier session is selected');
      assert.equal(acpSessionModeStatus(m.missionId, 'plan'), null);
    } finally {
      second.end();
    }
  } finally {
    stored.clear();
    m.dispose();
  }
});

test('a new session hides the earlier announcement while it starts, and a replaced one never clears its successor', async () => {
  const m = mission({ ...BASE, sessionModes: TABLE });
  const first = m.openOne(true, []);
  await first.driver.start();
  assert.notEqual(acpSessionModeStatus(m.missionId, null), null);
  const second = m.openOne(true, []);
  try {
    assert.equal(acpSessionModeStatus(m.missionId, null), null, 'opening, not started: nothing is known yet');
    await second.driver.start();
    assert.notEqual(acpSessionModeStatus(m.missionId, null), null, 'the new session announced its own');
    first.end();
    assert.deepEqual(acpSessionModeStatus(m.missionId, 'default')?.reachable, ['plan', 'default', 'acceptEdits'],
      'the replaced session closing late leaves the current one\'s modes');
  } finally {
    first.end();
    second.end();
    m.dispose();
  }
});
