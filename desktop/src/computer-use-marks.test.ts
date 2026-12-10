// Click by number: which elements get a number, in what order, and what a number means afterwards. The
// macOS helper is scripted and the accessibility tree held in memory: no window is opened, nothing is clicked.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { A11yRawNode } from './computer-use-a11y.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import { MAC_TRUST_SCRIPT } from './computer-use-input.js';
import { MAC_HELPER_BUNDLE_ID } from './computer-use-mac-port.js';
import { MARKS_DEFAULT_MAX, MarkStaleError, imageMarks, markCentre, resolveMark, selectMarks, type MarkSnapshot } from './computer-use-marks.js';
import { ComputerCommandError, parseComputerCommand, type ComputerCommand } from './computer-use-protocol.js';
import { ComputerUseService, type ComputerUseDeps, type MacHelperControl } from './computer-use-service.js';

const WINDOW = '100:1';
const AREA = { x: 0, y: 0, width: 1440, height: 900 };
const node = (path: string, role: string, name: string, x: number, y: number, w: number, h: number, actions: string[] = ['press'], extra: Partial<A11yRawNode> = {}): A11yRawNode =>
  ({ path, role, name, enabled: true, bounds: { x, y, width: w, height: h }, actions, ...extra });

/** A small window: a toolbar of two buttons, a field, a password field, a list scrolled past its third row. */
const TREE: A11yRawNode[] = [
  node('0', 'window', 'Editor', 0, 30, 800, 600, ['focus']),
  node('0.0', 'toolbar', '', 0, 30, 800, 40, []),
  node('0.0.0', 'button', 'Save', 400, 35, 60, 30),
  node('0.0.1', 'button', 'Open', 10, 35, 60, 30),
  node('0.1', 'textfield', 'Title', 10, 80, 300, 24, ['focus', 'set_value'], { value: 'Draft' }),
  node('0.2', 'textfield', 'Password', 10, 110, 300, 24, ['focus', 'set_value'], { value: 'hunter2' }),
  node('0.3', 'list', 'Files', 10, 150, 300, 100, ['focus']),
  node('0.3.0', 'listitem', 'a.txt', 10, 150, 300, 40, ['select']),
  node('0.3.1', 'listitem', 'b.txt', 10, 190, 300, 40, ['select']),
  node('0.3.2', 'listitem', 'c.txt (scrolled away)', 10, 260, 300, 40, ['select']),
  node('0.4', 'text', 'Just a label', 10, 300, 100, 20, ['scroll_into_view']),
  node('0.5', 'button', 'Disabled', 10, 330, 80, 24, ['press'], { enabled: false }),
  node('0.6', 'button', 'Hairline', 10, 360, 80, 2),
  node('0.7', 'row', 'Row', 400, 150, 200, 30, ['select']),
  node('0.7.0', 'cell', 'Cell', 400, 150, 200, 30, ['press']),
];

test('only the enabled, actionable and visible elements get a number, in reading order', () => {
  const marks = selectMarks(TREE, { windowId: WINDOW, area: AREA });
  assert.deepEqual(marks.map((mark) => mark.name), ['Open', 'Save', 'Title', 'Password', 'Files', 'a.txt', 'Row', 'b.txt']);
  assert.deepEqual(marks.map((mark) => mark.n), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(marks[0]!.id, `${WINDOW}#0.0.1`, 'the id is the element id of a11y_action');
  // Out of the scrolled list, under the hairline limit, disabled, no action, or the same rectangle as its row.
  for (const gone of ['c.txt (scrolled away)', 'Hairline', 'Disabled', 'Just a label', 'Cell', 'Editor']) assert.ok(!marks.some((mark) => mark.name === gone), gone);
});

test('the numbering is stable: the same screen gives the same numbers, whatever order the tree came in', () => {
  const once = selectMarks(TREE, { windowId: WINDOW, area: AREA });
  const again = selectMarks(TREE, { windowId: WINDOW, area: AREA });
  assert.deepEqual(again, once);
  // A new element further down does not renumber those above it.
  const grown = selectMarks([...TREE, node('0.8', 'button', 'Later', 10, 500, 80, 24)], { windowId: WINDOW, area: AREA });
  assert.deepEqual(grown.slice(0, once.length).map((mark) => [mark.n, mark.name]), once.map((mark) => [mark.n, mark.name]));
  assert.equal(grown.at(-1)!.name, 'Later');
});

test('a mark never carries a value: a password field is named and numbered, nothing more', () => {
  const marks = selectMarks(TREE, { windowId: WINDOW, area: AREA });
  const password = marks.find((mark) => mark.name === 'Password')!;
  assert.deepEqual(Object.keys(password).sort(), ['bounds', 'id', 'n', 'name', 'role']);
  assert.ok(!JSON.stringify(marks).includes('hunter2') && !JSON.stringify(marks).includes('Draft'));
});

test('an element outside the capture or under a window in front is left out', () => {
  const marks = selectMarks(TREE, { windowId: WINDOW, area: { x: 0, y: 0, width: 300, height: 900 }, occluders: [{ x: 0, y: 140, width: 800, height: 200 }] });
  assert.deepEqual(marks.map((mark) => mark.name), ['Open', 'Title', 'Password']);
  // Cut to the capture: Title is 300 points wide but the capture stops at 300.
  assert.equal(marks.find((mark) => mark.name === 'Title')!.bounds.width, 290);
});

test('the cap keeps the controls first, then the higher placed', () => {
  const many = [node('0', 'window', 'W', 0, 0, 1440, 900, [])];
  for (let i = 0; i < 120; i++) many.push(node(`0.${i}`, 'button', `B${i}`, (i % 10) * 100, Math.floor(i / 10) * 60 + 10, 80, 30));
  many.push(node('0.120', 'group', 'Focusable area', 1100, 10, 200, 100, ['focus']));
  const marks = selectMarks(many, { windowId: WINDOW, area: AREA });
  assert.equal(marks.length, MARKS_DEFAULT_MAX);
  assert.ok(!marks.some((mark) => mark.name === 'Focusable area'), 'a container that only takes a focus loses to the buttons');
  assert.ok(marks.every((mark) => Number(mark.name.slice(1)) < 80), 'the higher placed buttons are kept');
  assert.equal(selectMarks(many, { windowId: WINDOW, area: AREA, max: 5 }).length, 5);
});

test('marks are given in the pixels of the capture, as the clicks take them', () => {
  const [mark] = selectMarks([node('0', 'window', 'W', 0, 0, 800, 600, []), node('0.0', 'button', 'OK', 100, 200, 50, 20)], { windowId: WINDOW, area: AREA });
  // A 1440-point display captured at 720 px: half the size. A window capture starts at its region.
  assert.deepEqual(imageMarks([mark!], { width: 1440, height: 900, scaleFactor: 2 }, { width: 720, height: 450 }),
    [{ n: 1, id: `${WINDOW}#0.0`, role: 'button', name: 'OK', x: 50, y: 100, w: 25, h: 10 }]);
  assert.deepEqual(imageMarks([mark!], { width: 1440, height: 900, scaleFactor: 1 }, { width: 400, height: 300, region: { x: 50, y: 100, width: 400, height: 300 } })[0],
    { n: 1, id: `${WINDOW}#0.0`, role: 'button', name: 'OK', x: 50, y: 100, w: 50, h: 20 });
  assert.deepEqual(markCentre(mark!, { width: 1440, height: 900, scaleFactor: 1, originX: 0, originY: 0 }), { x: 125, y: 210 });
});

test('a number holds only on the last annotated capture, and while its window stays where it was', () => {
  const marks = selectMarks(TREE, { windowId: WINDOW, area: AREA });
  const snapshot: MarkSnapshot = { windowId: WINDOW, windowBounds: { x: 0, y: 30, width: 800, height: 600 }, frame: { width: 1024, height: 640 }, marks };
  assert.equal(resolveMark(snapshot, 2, { x: 0, y: 30, width: 800, height: 600 }).name, 'Save');
  assert.equal(resolveMark(snapshot, 2, { x: 0.5, y: 30, width: 800, height: 600 }).name, 'Save', 'half a point is no move');
  assert.throws(() => resolveMark(null, 1, undefined), MarkStaleError);
  assert.throws(() => resolveMark(snapshot, 99, undefined), MarkStaleError);
  assert.throws(() => resolveMark(snapshot, 1, null), MarkStaleError, 'the window is gone');
  assert.throws(() => resolveMark(snapshot, 1, { x: 40, y: 30, width: 800, height: 600 }), MarkStaleError, 'the window moved');
  assert.throws(() => resolveMark(snapshot, 1, { x: 0, y: 30, width: 900, height: 600 }), MarkStaleError, 'the window was resized');
});

test('the protocol takes marks on a capture, and a mark instead of x and y', () => {
  assert.deepEqual(parseComputerCommand('screenshot', { marks: true }), { command: 'screenshot', maxWidth: 1024, marks: 80 });
  assert.deepEqual(parseComputerCommand('screenshot', { marks: true, maxMarks: 20, windowId: 'front' }), { command: 'screenshot', maxWidth: 1024, windowId: 'front', marks: 20 });
  assert.deepEqual(parseComputerCommand('screenshot', { marks: false }), { command: 'screenshot', maxWidth: 1024 });
  assert.deepEqual(parseComputerCommand('click', { mark: 3 }), { command: 'click', mark: 3, button: 'left' });
  assert.deepEqual(parseComputerCommand('double_click', { mark: 3 }), { command: 'double_click', mark: 3 });
  assert.deepEqual(parseComputerCommand('move', { mark: 1 }), { command: 'move', mark: 1 });
  assert.deepEqual(parseComputerCommand('scroll', { mark: 1, deltaY: 3 }), { command: 'scroll', mark: 1, deltaX: 0, deltaY: 3 });
  assert.deepEqual(parseComputerCommand('a11y_action', { mark: 4, action: 'press' }), { command: 'a11y_action', mark: 4, action: 'press' });
  for (const [name, args] of [
    ['screenshot', { marks: 'yes' }], ['screenshot', { marks: true, maxMarks: 0 }], ['screenshot', { marks: true, maxMarks: 201 }], ['screenshot', { maxMarks: 10 }],
    ['click', { mark: 0 }], ['click', { mark: 1.5 }], ['click', { mark: 1, x: 3, y: 4 }], ['a11y_action', { mark: 1, id: '1:2#0', action: 'press' }], ['a11y_action', { mark: -1, action: 'press' }],
  ] as const) assert.throws(() => parseComputerCommand(name, args), ComputerCommandError, `${name} ${JSON.stringify(args)}`);
});

// ── Through the service ─────────────────────────────────────────────────────

const display = { width: 1440, height: 900, scaleFactor: 2 };
const EDITOR = { id: WINDOW, title: 'Editor', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true, bounds: { x: 0, y: 30, width: 800, height: 600 }, pid: 100 };

function setup(options: { helper?: boolean; drawn?: boolean; a11y?: 'ok' | 'missing' } = {}) {
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const windows = { list: [EDITOR] as Array<typeof EDITOR> };
  const port: MacHelperControl = {
    bundleId: MAC_HELPER_BUNDLE_ID,
    async call(cmd, args) {
      calls.push({ cmd, args: args ?? {} });
      switch (cmd) {
        case 'status': return { accessibility: true, screenRecording: true, version: '0.1.14', protocol: 1, pid: 1, screen: { locked: false, asleep: false, onConsole: true } };
        case 'a11y_probe': return { check: options.a11y ?? 'ok' };
        case 'foreground': return { bundle: 'com.apple.TextEdit', name: 'TextEdit', exe: 'TextEdit', title: 'Editor', pid: 100 };
        case 'list_windows': return { windows: windows.list };
        case 'window_at': return { title: 'Editor', pid: 100 };
        case 'keep_awake': return { held: true };
        case 'input': return { steps: 1 };
        case 'screenshot': {
          const marks = Array.isArray(args?.marks) ? args.marks : null;
          return { mimeType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 1]).toString('base64'), width: 1024, height: 640, ...(marks && options.drawn !== false ? { marksDrawn: marks.length } : {}) };
        }
        default: throw new Error(`unexpected ${cmd}`);
      }
    },
    async restart() { return true; },
  };
  const a11y = createFakeA11yBackend({ [WINDOW]: TREE }, options.a11y ?? 'ok');
  const deps: ComputerUseDeps = {
    platform: 'darwin', env: {}, display: () => display, cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8, 2]), screenPermission: () => 'granted',
    // Without the helper, the scripts answer: the grant, and the application in front.
    exec: async (command) => ({ stdout: command.args.includes(MAC_TRUST_SCRIPT) ? 'true' : JSON.stringify({ bundle: 'com.apple.TextEdit', name: 'TextEdit', exe: 'TextEdit', title: 'Editor', pid: 100 }) }),
    sleep: async () => undefined, activeMs: 30, a11y,
    ...(options.helper === false ? {} : { macHelper: port }),
  };
  const svc = new ComputerUseService(deps);
  const run = (command: ComputerCommand) => svc.handle('agent', command, [{ app: 'TextEdit', mode: 'foreground' }]) as Promise<Record<string, unknown>>;
  return { svc, run, calls, a11y, windows };
}

const stale = (error: unknown) => error instanceof ComputerCommandError && error.code === 'mark_stale' && error.statusCode === 409;

test('an annotated capture draws the marks through the helper and lists them in the capture\'s pixels', async () => {
  const { run, calls } = setup();
  const shot = await run(parseComputerCommand('screenshot', { marks: true }));
  const marks = shot.marks as Array<Record<string, unknown>>;
  assert.equal(marks.length, 8);
  assert.deepEqual(marks[1], { n: 2, id: `${WINDOW}#0.0.0`, role: 'button', name: 'Save', x: 284, y: 25, w: 43, h: 21 });
  assert.equal(shot.marksUnavailable, undefined);
  const drawn = calls.find((call) => call.cmd === 'screenshot')!;
  // The helper gets the rectangles in screen points, with their numbers, and nothing else of the elements.
  assert.deepEqual((drawn.args.marks as unknown[])[1], { n: 2, x: 400, y: 35, w: 60, h: 30 });
  assert.ok(!JSON.stringify(drawn.args).includes('Save'));
});

test('a click by number lands on the centre of the mark; a capture without marks ends the numbers', async () => {
  const { run, calls } = setup();
  await run(parseComputerCommand('screenshot', { marks: true }));
  await run(parseComputerCommand('click', { mark: 2 }));
  const input = calls.filter((call) => call.cmd === 'input').at(-1)!;
  assert.deepEqual((input.args.action as Record<string, unknown>), { kind: 'click', x: 430, y: 50, button: 'left', count: 1 });
  await run(parseComputerCommand('double_click', { mark: 2 }));
  await run(parseComputerCommand('screenshot', {}));
  await assert.rejects(run(parseComputerCommand('click', { mark: 2 })), stale);
});

test('a number goes stale when its window moves, and does not exist without an annotated capture', async () => {
  const { run, windows } = setup();
  await assert.rejects(run(parseComputerCommand('click', { mark: 1 })), stale);
  await run(parseComputerCommand('screenshot', { marks: true }));
  windows.list = [{ ...EDITOR, bounds: { x: 50, y: 30, width: 800, height: 600 } }];
  await assert.rejects(run(parseComputerCommand('scroll', { mark: 1, deltaY: 2 })), stale);
});

test('a11y_action by number acts on the element the mark numbered', async () => {
  const { run, a11y } = setup();
  await run(parseComputerCommand('screenshot', { marks: true }));
  await run(parseComputerCommand('a11y_action', { mark: 6, action: 'select' }));
  assert.deepEqual(a11y.acts.at(-1), { windowId: WINDOW, path: '0.3.0', action: 'select' });
});

test('without the helper, without accessibility, or with a helper that cannot draw: the capture comes back with marksUnavailable', async () => {
  for (const options of [{ helper: false }, { a11y: 'missing' as const }, { drawn: false }]) {
    const { run } = setup(options);
    let shot: Record<string, unknown>;
    try { shot = await run(parseComputerCommand('screenshot', { marks: true })); }
    catch (error) {
      // Without accessibility on macOS the service is not available at all: nothing to annotate then.
      assert.ok(options.a11y === 'missing' && error instanceof ComputerCommandError, JSON.stringify(options));
      continue;
    }
    assert.deepEqual([shot.marks, shot.marksUnavailable], [[], true], JSON.stringify(options));
    assert.equal(typeof shot.data, 'string');
    await assert.rejects(run(parseComputerCommand('click', { mark: 1 })), stale);
  }
});

test('an application without a tree gives marks: [] and marksUnavailable', async () => {
  const { run, a11y } = setup();
  a11y.setTree(WINDOW, [node('0', 'window', 'Game', 0, 30, 800, 600, [])]);
  const shot = await run(parseComputerCommand('screenshot', { marks: true }));
  assert.deepEqual([shot.marks, shot.marksUnavailable], [[], true]);
});

test('selecting the marks of a large tree stays cheap', () => {
  const big: A11yRawNode[] = [node('0', 'window', 'W', 0, 0, 1440, 900, [])];
  for (let i = 0; i < 1499; i++) big.push(node(`0.${i}`, i % 3 ? 'button' : 'text', `E${i}`, (i % 40) * 36, Math.floor(i / 40) * 24, 30, 20, i % 3 ? ['press'] : []));
  const started = performance.now();
  const marks = selectMarks(big, { windowId: WINDOW, area: AREA });
  const ms = performance.now() - started;
  assert.equal(marks.length, MARKS_DEFAULT_MAX);
  assert.ok(ms < 500, `selecting took ${ms.toFixed(1)} ms`);
});
