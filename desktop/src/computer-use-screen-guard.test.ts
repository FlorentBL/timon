// The screen guardian: a locked, asleep or switched-away screen refuses what needs it with computer_screen_locked,
// the display is kept awake while an agent works, and nothing ever tries to unlock anything. The helper is a
// scripted fake (its real socket answers are covered in computer-use-macos-helper.test.ts); no timer runs for real.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAC_HELPER_BUNDLE_ID, MacHelperError } from './computer-use-mac-port.js';
import { ComputerUseService, type ComputerUseDeps, type MacHelperControl } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand, type ComputerCommand } from './computer-use-protocol.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import type { SystemCommand } from './computer-use-input.js';

const display = { width: 1440, height: 900, scaleFactor: 2 };
const TEXTEDIT = { id: '100:1', title: 'Untitled', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true, bounds: { x: 0, y: 30, width: 800, height: 600 }, pid: 100 };
const FRONT = { bundle: 'com.apple.TextEdit', name: 'TextEdit', exe: 'TextEdit', title: 'Untitled', pid: 100 };
const USABLE = { locked: false, asleep: false, onConsole: true };
const ALLOWED = [{ app: 'TextEdit', mode: 'foreground' as const }];

/** A scripted helper whose screen state a test changes; every request is recorded. */
function fakeHelper(initial: { locked: boolean; asleep: boolean; onConsole: boolean } = USABLE) {
  const state = { screen: initial, lockedAtAction: false };
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const helper: MacHelperControl & { calls: typeof calls; state: typeof state } = {
    bundleId: MAC_HELPER_BUNDLE_ID, calls, state,
    async call(cmd, args) {
      calls.push({ cmd, args: args ?? {} });
      switch (cmd) {
        case 'status': return { accessibility: true, screenRecording: true, version: '0.1.14', protocol: 1, pid: 1, screen: state.screen };
        case 'a11y_probe': return { check: 'ok' };
        case 'foreground': return FRONT;
        case 'list_windows': return { windows: [TEXTEDIT] };
        case 'wait_for': throw new MacHelperError('unknown_command', 'Unknown command.');
        case 'keep_awake': return { held: args?.on === true };
        case 'input': case 'focus_window': case 'resolve_app': case 'open_app':
          if (state.lockedAtAction) throw new MacHelperError('screen_locked', 'The screen cannot be used.', { screen: state.screen });
          return {};
        default: throw new Error(`unexpected ${cmd}`);
      }
    },
    async restart() { return true; },
  };
  return helper;
}

function setup(helper: MacHelperControl | null, overrides: Partial<ComputerUseDeps> = {}) {
  const states: Array<{ active: boolean; stopped: boolean; screenLocked: boolean }> = [];
  const clock = { now: 1_000_000 };
  const svc = new ComputerUseService({
    platform: 'darwin', env: {},
    display: () => display,
    cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted',
    sleep: async (ms) => { clock.now += ms; },
    now: () => clock.now,
    activeMs: 30,
    a11y: createFakeA11yBackend({}),
    onState: (state) => states.push(state),
    ...(helper ? { macHelper: helper } : {}),
    ...overrides,
    exec: async (_command: SystemCommand) => ({ stdout: 'true' }),
  });
  const run = (name: string, args: Record<string, unknown> = {}, actor: 'agent' | 'human' = 'agent') =>
    svc.handle(actor, parseComputerCommand(name, args), ALLOWED);
  return { svc, run, states, clock };
}

const lockedRefusal = (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_screen_locked' && e.statusCode === 409
  && /unlock it themselves|Never try to unlock/.test(e.message) && /type a password/.test(e.message);

const NEEDS_SCREEN: Array<[string, Record<string, unknown>]> = [
  ['screenshot', {}], ['click', { x: 10, y: 10 }], ['double_click', { x: 10, y: 10 }], ['move', { x: 10, y: 10 }],
  ['drag', { fromX: 1, fromY: 1, toX: 2, toY: 2 }], ['type', { text: 'a' }], ['key', { keys: 'Enter' }], ['scroll', { x: 1, y: 1, deltaY: 3 }],
  ['focus_window', { id: '100:1' }], ['open_app', { app: 'TextEdit' }], ['wait_for', { condition: 'stable', timeoutMs: 100 }],
];

for (const [label, screen] of [
  ['locked (or the screen saver is running)', { locked: true, asleep: false, onConsole: true }],
  ['asleep', { locked: false, asleep: true, onConsole: true }],
  ['switched to another user', { locked: false, asleep: false, onConsole: false }],
] as const) {
  test(`a ${label} screen refuses every action that needs it with computer_screen_locked (409), before anything is done`, async () => {
    const helper = fakeHelper(screen);
    const { run } = setup(helper);
    for (const [name, args] of NEEDS_SCREEN) await assert.rejects(run(name, args), lockedRefusal, name);
    assert.ok(!helper.calls.some((call) => ['input', 'focus_window', 'open_app', 'resolve_app'].includes(call.cmd)), 'nothing reached the machine');
    assert.ok(!helper.calls.some((call) => call.cmd === 'keep_awake' && call.args.on === true), 'no assertion is taken for a refused action');
  });
}

test('accessibility reads, other waits and a person are not stopped by a locked screen', async () => {
  const helper = fakeHelper({ locked: true, asleep: false, onConsole: true });
  const { run } = setup(helper);
  assert.deepEqual(await run('list_windows'), [TEXTEDIT].map(({ id, title, app, focused }) => ({ id, title, app, focused })));
  assert.equal((await run('wait_for', { condition: 'window', match: 'nothing', timeoutMs: 0 }) as { condition: string }).condition, 'window');
  // A person at the machine is not an agent waiting for a screen: their own actions are not judged here.
  await run('move', { x: 5, y: 5 }, 'human');
});

test('the helper refusing at the last moment is the same refusal, and the banner says the agent is waiting', async () => {
  const helper = fakeHelper();
  helper.state.lockedAtAction = true;
  const { run, states, svc } = setup(helper);
  await assert.rejects(run('click', { x: 10, y: 10 }), lockedRefusal);
  assert.equal(states.at(-1)?.screenLocked, true);
  assert.equal((await svc.status()).screenLocked, true);
});

test('a refusal shows "screen locked" on the banner, and the next action that passes clears it', async () => {
  const helper = fakeHelper({ locked: true, asleep: false, onConsole: true });
  const { run, states, svc } = setup(helper);
  await assert.rejects(run('screenshot'), lockedRefusal);
  assert.deepEqual(states.at(-1), { active: true, stopped: false, screenLocked: true });
  assert.deepEqual((await svc.status()).screen, { locked: true, asleep: false, onConsole: true });
  helper.state.screen = USABLE;
  await run('move', { x: 5, y: 5 });
  assert.equal(states.at(-1)?.screenLocked, false);
  assert.equal((await svc.status()).screenLocked, false);
});

test('the banner goes with the agent\'s quiet delay, like the "active" one', async () => {
  const helper = fakeHelper({ locked: true, asleep: false, onConsole: true });
  const { run, states, svc, clock } = setup(helper, { activeMs: 5 });
  await assert.rejects(run('click', { x: 1, y: 1 }), lockedRefusal);
  clock.now += 100;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(svc.isActive, false);
  assert.equal(states.at(-1)?.screenLocked, false);
});

test('without the helper nothing is read and nothing is refused (documented)', async () => {
  const { run } = setup(null);
  const reasons: string[] = [];
  try { await run('move', { x: 5, y: 5 }); } catch (e) { reasons.push((e as ComputerCommandError).code); }
  assert.ok(!reasons.includes('computer_screen_locked'));
});

test('the display is kept awake once an agent acts, renewed rarely, and released after the quiet delay and at Stop', async () => {
  const helper = fakeHelper();
  const { run, svc, clock } = setup(helper, { activeMs: 5 });
  const awake = () => helper.calls.filter((call) => call.cmd === 'keep_awake');
  await run('list_windows');
  assert.deepEqual(awake().map((call) => call.args.on), [true]);
  assert.equal(awake()[0]!.args.ttlSeconds, 60, 'the helper lets it go by itself if nobody renews it');
  await run('list_windows');
  assert.equal(awake().length, 1, 'actions in a row do not call the helper again');
  clock.now += 25_000;
  await run('list_windows');
  assert.deepEqual(awake().map((call) => call.args.on), [true, true], 'renewed after a while');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(awake().map((call) => call.args.on), [true, true, false], 'released after the quiet delay');
  // Stop releases at once.
  await run('list_windows');
  assert.equal(awake().at(-1)!.args.on, true);
  svc.stop();
  assert.equal(awake().at(-1)!.args.on, false);
});

test('a person\'s action keeps nothing awake, and the setting keepAwake=false turns it off', async () => {
  const helper = fakeHelper();
  const person = setup(helper);
  await person.run('list_windows', {}, 'human');
  assert.equal(helper.calls.filter((call) => call.cmd === 'keep_awake').length, 0);
  const off = fakeHelper();
  const { run } = setup(off, { keepAwake: () => false });
  await run('list_windows');
  assert.equal(off.calls.filter((call) => call.cmd === 'keep_awake' && call.args.on === true).length, 0);
});

test('commands the guard knows are all parsed commands (a renamed command must not slip out of it)', () => {
  for (const [name, args] of NEEDS_SCREEN) assert.doesNotThrow(() => parseComputerCommand(name, args) as ComputerCommand, name);
});
