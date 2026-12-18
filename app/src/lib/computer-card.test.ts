import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textOfBlocksString } from './tool-result-blocks';
import {
  actionDetail, callOfResult, computerCommandOf, entriesOfGroup, computerThumbUrl, fetchMissionComputerJournal, groupComputerCalls, splitStackedCalls, summarizeComputerCalls, thumbOfResult, uiComputerThumbPath,
  type ComputerCallLike, type ComputerCardEntry,
} from './computer-card';

const T = 'mcp__timon-computer__computer_';
const THUMB = '0b9d1d2e-3c4f-4a5b-8c6d-7e8f90a1b2c3.jpg';
let n = 0;
const call = (command: string, input: Record<string, unknown> = {}, result?: string, at = 1000 + n * 100): ComputerCallLike =>
  ({ id: `c${n++}`, name: `${T}${command}`, input, startedAt: at, ...(result === undefined ? {} : { result: { text: result, isError: false } }) });

test('only the timon-computer tools are computer calls', () => {
  assert.equal(computerCommandOf(`${T}click`), 'click');
  assert.equal(computerCommandOf('computer_screenshot'), 'screenshot');
  assert.equal(computerCommandOf('mcp__timon-browser__click'), null);
  assert.equal(computerCommandOf('Bash'), null);
  assert.equal(computerCommandOf(undefined), null);
});

test('consecutive computer calls make one block; another tool splits them', () => {
  const bash = { id: 'b', name: 'Bash' };
  const blocks = groupComputerCalls([call('click'), call('type'), bash, call('key'), call('click')]);
  assert.deepEqual(blocks.map((b) => (b.kind === 'computer' ? b.tools.length : 'tool')), [2, 'tool', 2]);
});

test('stacked mode: stack, card, stack around Codex computer calls', () => {
  const segments = splitStackedCalls([
    { id: 'a', name: 'Bash' },
    { id: 'b', name: 'Read' },
    { id: 'c1', name: 'mcp__timon_computer__computer_open_app' },
    { id: 'c2', name: 'mcp__timon_computer__computer_click' },
    { id: 'c3', name: 'mcp__timon_computer__computer_type' },
    { id: 'd', name: 'Bash' },
  ]);
  assert.deepEqual(segments.map((s) => [s.kind, s.tools.map((t) => t.id)]), [
    ['stack', ['a', 'b']], ['computer', ['c1', 'c2', 'c3']], ['stack', ['d']],
  ]);
  assert.deepEqual(splitStackedCalls([{ id: 'c1', name: `${T}click` }]).map((s) => s.kind), ['computer']);
});

test('the title names the application and counts the actions', () => {
  const tools = [
    call('open_app', { app: '/Applications/Calculator.app' }, '{"name":"Calculator"}'),
    call('click', { x: 1, y: 2 }, 'ok'), call('click', { mark: 4 }, 'ok'), call('double_click', { x: 1, y: 2 }, 'ok'), call('click', { x: 3, y: 4 }, 'ok'),
    call('type', { text: '42' }, 'ok'),
  ];
  const view = summarizeComputerCalls(tools);
  assert.equal(view.title, 'Calculator — 4 clicks, 1 entry');
  assert.equal(view.app, 'Calculator');
  assert.equal(view.state, 'done');
});

test('a batch counts its steps, and a call still waiting for its answer is in progress', () => {
  const batch = call('actions', { steps: [{ action: 'click', x: 1, y: 1 }, { action: 'type', text: 'hello' }, { action: 'key', keys: 'Enter' }] });
  const view = summarizeComputerCalls([batch]);
  assert.equal(view.title, 'Computer — 1 click, 1 entry, 1 key press');
  assert.equal(view.state, 'running');
});

test('typed text never appears in the title, the details or the rows', () => {
  const secret = 'hunter2-secret';
  const tools = [
    call('type', { text: secret }, 'ok'),
    call('a11y_action', { id: 'w#1', action: 'set_value', value: secret }, 'ok'),
    call('actions', { steps: [{ action: 'type', text: secret }, { action: 'a11y_action', id: 'w#2', do: 'set_value', value: secret }] }, 'ok'),
  ];
  const view = summarizeComputerCalls(tools);
  assert.equal(JSON.stringify(view).includes(secret), false);
  assert.equal(view.actions[0]?.detail, `${secret.length} characters`);
  assert.equal(actionDetail('a11y_action', { action: 'set_value', value: secret }), `set_value · ${secret.length} characters`);
  assert.equal(actionDetail('type', { length: 4 }), '4 characters');
});

test('the thumbnail is the latest capture named in the results', () => {
  const other = '1b9d1d2e-3c4f-4a5b-8c6d-7e8f90a1b2c3.jpg';
  const tools = [call('screenshot', {}, `{"width":1,"thumb":"${other}"}`), call('click', {}, 'ok'), call('screenshot', {}, `{"width":1,"app":"Notes","thumb":"${THUMB}"}`)];
  const view = summarizeComputerCalls(tools);
  assert.equal(view.thumb, THUMB);
  assert.equal(view.app, 'Notes');
  assert.equal(thumbOfResult('{"thumb":"../../etc/passwd"}'), null);
});

test('the card shows the latest picture: an action\'s live thumbnail beats an older capture, a fresh capture beats the journal', () => {
  const live = '2b9d1d2e-3c4f-4a5b-8c6d-7e8f90a1b2c3.jpg';
  const tools = [call('screenshot', {}, `{"width":1,"thumb":"${THUMB}"}`, 1000), call('click', { x: 1, y: 1 }, 'ok', 2000)];
  const line = (id: number, at: number, thumb: string | null): ComputerCardEntry => ({ id, at, command: id === 1 ? 'screenshot' : 'click', args: {}, result: 'ok', duration_ms: 3, thumb });
  assert.equal(summarizeComputerCalls(tools, [line(1, 1010, THUMB), line(2, 2010, live)]).thumb, live);
  assert.equal(summarizeComputerCalls(tools, [line(1, 1010, THUMB), line(2, 2010, null)]).thumb, THUMB);
  const journalBehind = [call('click', { x: 1, y: 1 }, 'ok', 2000), call('screenshot', {}, `{"thumb":"${THUMB}"}`, 3000)];
  assert.equal(summarizeComputerCalls(journalBehind, [line(2, 2010, live)]).thumb, THUMB, 'the journal has not caught up with the capture yet');
});

test('a refusal shows its code from the journal, and only while it is the last action', () => {
  const tools = [call('screenshot', {}, 'refused', 5000)];
  const entry = (id: number, result: string): ComputerCardEntry => ({ id, at: 5100, command: 'screenshot', args: {}, result, duration_ms: 3, thumb: null });
  assert.deepEqual([summarizeComputerCalls(tools, [entry(1, 'computer_app_excluded')]).state, summarizeComputerCalls(tools, [entry(1, 'computer_app_excluded')]).code], ['refused', 'computer_app_excluded']);
  assert.equal(summarizeComputerCalls(tools, [entry(1, 'computer_app_excluded'), { ...entry(2, 'ok'), at: 5200 }]).state, 'done');
});

test('a refused screenshot of an excluded application has no thumbnail, even if the journal row carried none', () => {
  const tools = [call('screenshot', {}, 'Refused: computer_app_excluded', 7000)];
  const view = summarizeComputerCalls(tools, [{ id: 3, at: 7100, command: 'screenshot', args: { app: 'Vault' }, result: 'computer_app_excluded', duration_ms: 1, thumb: null }]);
  assert.equal(view.thumb, null);
  assert.equal(view.state, 'refused');
});

test('journal lines of other moments are not the group\'s', () => {
  const tools = [call('click', { x: 1, y: 1 }, 'ok', 10_000)];
  const lines: ComputerCardEntry[] = [
    { id: 1, at: 10_050, command: 'click', args: { x: 1, y: 1 }, result: 'ok', duration_ms: 5, thumb: null },
    { id: 2, at: 900_000, command: 'click', args: { x: 9, y: 9 }, result: 'ok', duration_ms: 5, thumb: null },
  ];
  assert.equal(summarizeComputerCalls(tools, lines).actions.length, 1);
});

test('thumbnail addresses accept only what the daemon writes', () => {
  assert.equal(computerThumbUrl('abc-123', THUMB), `/api/ui/computer/thumb/abc-123/${THUMB}`);
  assert.equal(uiComputerThumbPath('abc-123', '../x.jpg'), null);
  assert.equal(uiComputerThumbPath('../x', THUMB), null);
});

test('two groups close in time list only the lines of their own calls', () => {
  const line = (id: number, call_key: string | null, at: number): ComputerCardEntry =>
    ({ id, at, command: 'key', args: { keys: 'a' }, result: 'ok', duration_ms: 5, thumb: null, call_key });
  const first = [call('actions', { steps: [{ action: 'key', keys: 'a' }] }, '{"steps":1,"call":"ab12cd.1"}', 10_000)];
  const second = [call('actions', { steps: [{ action: 'key', keys: 'a' }] }, '{"steps":1,"call":"ab12cd.3"}', 10_400)];
  const lines = [line(1, 'ab12cd.1', 10_100), line(2, 'ab12cd.2', 10_200), line(3, 'ab12cd.3', 10_500)];
  assert.deepEqual(entriesOfGroup(first, lines).map((e) => e.id), [1]);
  assert.deepEqual(entriesOfGroup(second, lines).map((e) => e.id), [3]);
});

test('a call without a number in the middle of numbered ones keeps its lines, and a running call gets the lines after the last number', () => {
  const line = (id: number, call_key: string): ComputerCardEntry =>
    ({ id, at: 10_100, command: 'click', args: {}, result: 'ok', duration_ms: 5, thumb: null, call_key });
  const lines = [line(1, 'ab12cd.1'), line(2, 'ab12cd.2'), line(3, 'ab12cd.3'), line(4, 'ab12cd.4')];
  const done = [call('click', {}, '{"call":"ab12cd.1"}', 10_000), call('a11y_tree', {}, 'tree', 10_050), call('click', {}, '{"call":"ab12cd.3"}', 10_060)];
  assert.deepEqual(entriesOfGroup(done, lines).map((e) => e.id), [1, 2, 3]);
  const running = [...done, call('click', {})];
  assert.deepEqual(entriesOfGroup(running, lines).map((e) => e.id), [1, 2, 3, 4]);
});

test('lines written before calls were numbered still match by time', () => {
  const old: ComputerCardEntry = { id: 1, at: 10_050, command: 'click', args: {}, result: 'ok', duration_ms: 5, thumb: null };
  assert.equal(entriesOfGroup([call('click', {}, 'ok', 10_000)], [old]).length, 1);
  assert.equal(callOfResult('{"call":"ab12cd.12"}'), 'ab12cd.12');
  assert.equal(callOfResult('no number'), null);
});

test('every real spelling of the computer server is recognised, others are not', () => {
  // Claude keeps the dash of the server name; Codex turns it into an underscore.
  assert.equal(computerCommandOf('mcp__timon-computer__computer_open_app'), 'open_app');
  assert.equal(computerCommandOf('mcp__timon_computer__computer_open_app'), 'open_app');
  assert.equal(computerCommandOf('mcp__timon_computer__computer_a11y_action'), 'a11y_action');
  assert.equal(computerCommandOf('mcp__timon_computer__a11y_action'), null);
  assert.equal(computerCommandOf('mcp__chrome__computer'), null);
  assert.equal(computerCommandOf('mcp__timon_browser__computer_click'), null);
  assert.equal(computerCommandOf('mcp__timon_computer__click'), null);
});

test('Codex-named calls make one Calculator card with their actions', () => {
  const C = 'mcp__timon_computer__computer_';
  const codex = (command: string, input: Record<string, unknown>, result: string, at: number): ComputerCallLike =>
    ({ id: `x${at}`, name: `${C}${command}`, input, startedAt: at, result: { text: result, isError: false } });
  const tools = [
    codex('open_app', { app: 'Calculator' }, '{"name":"Calculator"}', 1000),
    codex('a11y_tree', {}, 'tree', 1100),
    ...Array.from({ length: 7 }, (_, i) => codex('a11y_action', { id: `w#${i}`, action: 'press' }, 'ok', 1200 + i * 100)),
    codex('screenshot', {}, `{"thumb":"${THUMB}"}`, 2000),
  ];
  const blocks = groupComputerCalls(tools);
  assert.equal(blocks.length, 1);
  const view = summarizeComputerCalls(tools);
  assert.equal(view.app, 'Calculator');
  assert.ok(view.title.startsWith('Calculator'));
  assert.ok(view.actions.length >= 7);
  assert.equal(thumbOfResult(tools[tools.length - 1]!.result?.text ?? ''), THUMB);
});

test('Cua 19: a Codex image screenshot gets its thumbnail, and the title uses the readable app name', () => {
  const C = 'mcp__timon_computer__computer_';
  const tool = (command: string, input: Record<string, unknown>, text: string, at: number): ComputerCallLike =>
    ({ id: `k${at}`, name: `${C}${command}`, input, startedAt: at, result: { text, isError: false } });
  const thumb = '2a2fb3aa-991f-49e9-987a-4eb784940f17.png';
  const tools = [
    tool('open_app', { app: 'com.apple.calculator' }, '', 1000),
    tool('a11y_tree', {}, 'tree', 1100),
    tool('a11y_action', { id: 'w#1', action: 'press' }, '{"ok":true,"call":"zdxxbn.3"}', 1200),
    tool('a11y_tree', {}, 'tree', 1300),
    tool('screenshot', {}, '', 1400),
  ];
  const row = (id: number, command: string, key: string, args: Record<string, unknown>, th: string | null = null): ComputerCardEntry =>
    ({ id, at: 1000 + id * 100, command, args, result: 'ok', duration_ms: 5, thumb: th, call_key: key });
  const journal = [
    row(1, 'open_app', 'zdxxbn.1', { app: 'com.apple.calculator' }),
    row(2, 'a11y_tree', 'zdxxbn.2', { app: 'Calculatrice' }),
    row(3, 'a11y_action', 'zdxxbn.3', { id: 'w#1', action: 'press' }),
    row(4, 'a11y_tree', 'zdxxbn.4', { app: 'Calculatrice' }),
    row(5, 'screenshot', 'zdxxbn.5', { app: 'Calculatrice' }, thumb),
    row(6, 'screenshot', 'zdxxbn.6', { app: 'Calculatrice' }, '0b9d1d2e-3c4f-4a5b-8c6d-7e8f90a1b2c3.png'),
  ];
  const view = summarizeComputerCalls(tools, journal);
  assert.equal(view.thumb, thumb);
  assert.equal(view.app, 'Calculatrice');
  assert.ok(view.title.startsWith('Calculatrice'));
  // Bundle id only: still shown rather than nothing.
  assert.equal(summarizeComputerCalls([tools[0]!], [journal[0]!]).app, 'com.apple.calculator');
});

test('Cua 20: the raw Codex events (results stored as a JSON string of blocks) give the thumbnail and a readable title', () => {
  const C = 'mcp__timon_computer__computer_';
  const thumb = '2a2fb3aa-991f-49e9-987a-4eb784940f17.png';
  // As stored: the tool_result content is a string holding the JSON of the blocks.
  const stored = (blocks: unknown[]): string => JSON.stringify(blocks);
  const text = (o: unknown) => ({ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o) });
  const raw: Array<[string, Record<string, unknown>, string]> = [
    ['open_app', { app: 'com.apple.calculator' }, stored([text({ name: 'Calculator', bundleId: 'com.apple.calculator', launched: true, pid: 91224, windowId: '4009', call: 'zdxxbn.1' })])],
    ['a11y_tree', { windowId: '4009' }, stored([text('window #4009 "Calculatrice" (Calculatrice)\n#4009#0 window "Calculatrice"')])],
    ['actions', { screenshot: false, steps: Array.from({ length: 7 }, (_, i) => ({ action: 'a11y_action', id: `4009#${i}`, do: 'press' })) }, stored([text({ steps: 7, call: 'zdxxbn.3' })])],
    ['a11y_tree', { windowId: '4009' }, stored([text('window #4009 "Calculatrice" (Calculatrice) - unchanged since your last read')])],
    ['screenshot', { windowId: '4009', marks: true }, stored([
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      text({ width: 460, height: 816, windowId: '4009', app: 'Calculatrice', thumb, call: 'zdxxbn.5', marks: [] }),
    ])],
  ];
  const tools = raw.map(([command, input, content], i): ComputerCallLike =>
    ({ id: `r${i}`, name: `${C}${command}`, input, startedAt: 1000 + i * 100, result: { text: textOfBlocksString(content), isError: false } }));
  const row = (id: number, command: string, key: string, args: Record<string, unknown>, th: string | null = null): ComputerCardEntry =>
    ({ id, at: 1000 + id * 100, command, args, result: 'ok', duration_ms: 5, thumb: th, call_key: key });
  const journal = [
    row(1, 'open_app', 'zdxxbn.1', { app: 'Calculator' }),
    row(2, 'a11y_tree', 'zdxxbn.2', { app: 'Calculatrice' }),
    ...Array.from({ length: 7 }, (_, i) => row(3 + i, 'a11y_action', 'zdxxbn.3', { id: `4009#${i}`, action: 'press' })),
    row(10, 'a11y_tree', 'zdxxbn.4', { app: 'Calculatrice' }),
    row(11, 'screenshot', 'zdxxbn.5', { app: 'Calculatrice' }, thumb),
  ];
  assert.equal(callOfResult(tools[4]!.result?.text), 'zdxxbn.5');
  for (const withJournal of [journal, []]) {
    const view = summarizeComputerCalls(tools, withJournal);
    assert.equal(view.thumb, thumb);
    assert.ok(!/com\.apple/.test(view.title), view.title);
    assert.ok(view.title.startsWith('Calcul'), view.title);
  }
  assert.equal(entriesOfGroup(tools, journal).length, journal.length);
});

test('textOfBlocksString keeps every text block, drops images, leaves other strings alone', () => {
  assert.equal(textOfBlocksString('[{"type":"image","data":"x"},{"type":"text","text":"a"},{"type":"text","text":"b"}]'), 'a\nb');
  assert.equal(textOfBlocksString('plain'), 'plain');
  assert.equal(textOfBlocksString('[1,2]'), '[1,2]');
  assert.equal(textOfBlocksString('[{"type":"text"'), '[{"type":"text"');
  // Typed records that are not MCP content must reach the chat untouched, never '(empty)'.
  for (const s of ['[{"type":"file","name":"a"}]', '[{"type":"PushEvent","id":"1"}]', '[{"type":"image","data":"x"}]']) {
    assert.equal(textOfBlocksString(s), s);
  }
});

const journalEntry = (command: string): ComputerCardEntry => ({ id: 1, at: 1000, command, args: {}, result: 'ok', duration_ms: 3, thumb: null });

test('the journal read returns its entries, and null for a refusal, a failure or an unusable id', async (t) => {
  const seen: string[] = [];
  let answer: () => Response = () => Response.json({ entries: [journalEntry('a')] });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return answer();
  });
  assert.deepEqual(await fetchMissionComputerJournal('m1'), [journalEntry('a')]);
  answer = () => new Response(null, { status: 403 });
  assert.equal(await fetchMissionComputerJournal('m1'), null);
  answer = () => Response.json({ entries: 'nope' });
  assert.equal(await fetchMissionComputerJournal('m1'), null);
  answer = () => { throw new TypeError('offline'); };
  assert.equal(await fetchMissionComputerJournal('m1'), null);
  assert.equal(await fetchMissionComputerJournal('../etc'), null);
  assert.deepEqual(seen, Array(4).fill('/api/ui/computer/journal?mission=m1'));
});

test('a settled journal read is never replayed: a later read sees the new entries', async (t) => {
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ entries: [journalEntry(`e${++n}`)] }));
  assert.deepEqual(await fetchMissionComputerJournal('m1'), [journalEntry('e1')]);
  assert.deepEqual(await fetchMissionComputerJournal('m1'), [journalEntry('e2')]);
  assert.equal(n, 2);
});

// Every bubble of a conversation with computer calls mounts its own journal read: ten bubbles reaching the screen
// together sent ten identical requests.
test('overlapping journal reads of one conversation leave as one request; each caller owns its entries', async (t) => {
  const seen: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    seen.push(String(input));
    await gate;
    return Response.json({ entries: [journalEntry(String(input).endsWith('m1') ? 'one' : 'two')] });
  });
  const reads = Promise.all([
    ...Array.from({ length: 10 }, () => fetchMissionComputerJournal('m1')),
    fetchMissionComputerJournal('m2'),
  ]);
  release();
  const all = await reads;
  assert.deepEqual(seen, ['/api/ui/computer/journal?mission=m1', '/api/ui/computer/journal?mission=m2']);
  for (const entries of all.slice(0, 10)) assert.deepEqual(entries, [journalEntry('one')]);
  assert.deepEqual(all[10], [journalEntry('two')]);
  all[0]?.push(journalEntry('mine'));
  assert.equal(all[1]?.length, 1);
});
