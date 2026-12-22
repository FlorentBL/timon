import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserAccessibility } from './native-browser-accessibility.js';

const frame = { id: 'main', loaderId: 'document' };
const node = (id: number, role: string, name: string, children: number[] = []) => ({
  nodeId: String(id), backendDOMNodeId: id, role: { value: role }, name: { value: name }, childIds: children.map(String),
});

test('deltas track stable controls, text edits and order, falling back on incompatible snapshots', async () => {
  const ax = new BrowserAccessibility();
  let loaderId = 'one';
  let ids = [2, 3, 4, 5, 6, 7, 8, 9];
  let renamed = false;
  const send = async (method: string) => method === 'Page.getFrameTree'
    ? { frameTree: { frame: { ...frame, loaderId } } }
    : { nodes: [node(1, 'RootWebArea', '', [...ids, 100]),
      ...ids.map(i => node(i, 'button', renamed && i === 3 ? 'Different' : 'Button ' + i)),
      node(100, 'StaticText', renamed ? 'Hello new world' : 'Hello world')] };
  const read = async (since?: string, owner = 'a', options = {}) =>
    (await ax.snapshot(send, owner, '', renamed ? 'New' : 'Old', { since, ...options })).result;
  const first = await read();
  assert.ok('elements' in first);
  const other = await read(first.snapshotId, 'b');
  assert.ok('elements' in other);
  assert.notEqual(first.elements[0]?.uid, other.elements[0]?.uid);
  ids = [4, 3, 10, 5, 6, 7, 8, 9];
  renamed = true;
  const next = await read(first.snapshotId);
  assert.ok('diff' in next);
  const { diff } = next;
  assert.deepEqual(diff.removed, [first.elements[0]?.uid]);
  assert.deepEqual(diff.changed, [{ ...first.elements[1], label: 'Different' }]);
  assert.deepEqual(diff.text, { start: 6, deleteCount: 0, insert: 'new ' });
  assert.equal(diff.title, 'New');
  assert.equal(diff.added[0]?.index, 2);
  assert.equal(diff.added[0]?.element.label, 'Button 10');
  assert.deepEqual(diff.order?.slice(0, 3), [first.elements[2]?.uid, first.elements[1]?.uid, diff.added[0]?.element.uid]);
  const unchanged = await read(next.snapshotId);
  assert.ok('diff' in unchanged);
  assert.deepEqual(unchanged.diff, { since: next.snapshotId, added: [], removed: [], changed: [] });
  const expired = await read(next.snapshotId);
  assert.ok('elements' in expired);
  const filtered = await read(expired.snapshotId, 'a', { role: 'button' });
  assert.ok('elements' in filtered);
  const partial = await read(filtered.snapshotId, 'a', { limit: 1 });
  assert.ok('truncated' in partial && partial.truncated);
  assert.ok('elements' in await read(partial.snapshotId, 'a', { limit: 1 }));
  const full = await read();
  loaderId = 'two';
  const replacement = await read(full.snapshotId);
  assert.ok('elements' in replacement);
  ax.invalidate();
  assert.ok('elements' in await read(replacement.snapshotId));
});

test('large trees keep dialogs, filter before limiting and bound encoded bytes', async () => {
  const ax = new BrowserAccessibility();
  const buttons = Array.from({ length: 400 }, (_, i) => node(i + 2, 'button', '🟢'.repeat(78) + i));
  const content = Array.from({ length: 100 }, (_, i) => node(i + 500, 'StaticText', '🟢'.repeat(256)));
  const children = [...buttons, ...content, node(700, 'dialog', 'Payment', [701])];
  const nodes = [node(1, 'RootWebArea', '', children.map(c => c.backendDOMNodeId)), ...children, node(701, 'button', 'Cancel')];
  const send = async (method: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame } };
    assert.equal(method, 'Accessibility.getFullAXTree');
    return { nodes };
  };
  const page = await ax.snapshot(send, 'owner', '', '', {});
  assert.ok(page.result.truncated);
  assert.ok(page.result.elements.length < 250);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 48 * 1024);
  assert.equal(page.result.elements[0]?.role, 'dialog');
  assert.deepEqual(page.result.elements[1]?.context, ['dialog Payment']);
  const filtered = await ax.snapshot(send, 'owner', '', '', { role: 'BUTTON', name: '399', limit: 1 });
  assert.equal(filtered.result.elements.length, 1);
  assert.ok(String(filtered.result.elements[0]?.label).endsWith('399'));
  assert.equal(filtered.result.text, '');
  assert.equal(filtered.result.truncated, false);
  const clipped = await ax.snapshot(send, 'owner', '', '', { role: 'button', limit: 1 });
  assert.equal(clipped.result.elements[0]?.label, 'Cancel');
  assert.ok(clipped.result.truncated);
});

test('missing frame coverage suggests visual inspection without a script or an external session', async () => {
  const ax = new BrowserAccessibility();
  const send = async (method: string, params?: Record<string, unknown>) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame, childFrames: [{ frame: { id: 'other' } }] } };
    assert.equal(method, 'Accessibility.getFullAXTree');
    if (params?.frameId === 'other') throw new Error('inaccessible');
    return { nodes: [node(1, 'button', 'OK')] };
  };
  const { result } = await ax.snapshot(send, 'mission', '', '', {});
  assert.match(result.visualFallback!, /take_screenshot/);
  assert.equal(result.elements[0]?.label, 'OK');
  const uid = result.elements[0]?.uid;
  const fail = async () => assert.fail('an invalid reference must not touch the renderer');
  await assert.rejects(ax.act(fail, fail, 'foreign', { operation: 'click', uid }), /Stale/);
  ax.invalidate();
  await assert.rejects(ax.act(fail, fail, 'mission', { operation: 'click', uid }), /Stale/);
});

test('a fill arms the gesture only once a select option changed, and a refusal takes it back', async () => {
  const ax = new BrowserAccessibility();
  let reply: Record<string, unknown> = { error: 'Not an editable field.' };
  const send = async (method: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'DOM.resolveNode') return { object: { objectId: 'element' } };
    if (method === 'Runtime.callFunctionOn') return { result: { value: reply } };
    if (method === 'Runtime.releaseObject') return {};
    return { nodes: [node(1, 'textbox', 'Name')] };
  };
  const { result } = await ax.snapshot(send, 'owner', '', '', {});
  const uid = result.elements[0]?.uid;
  const states: string[] = [];
  const edit = { arm: () => states.push('arm'), disarm: () => states.push('disarm') };
  const typed: unknown[] = [];
  const input = async (event: Record<string, unknown>) => { typed.push(event); };
  await assert.rejects(ax.act(send, input, 'owner', { operation: 'fill', uid, value: 'x' }, edit), /Not an editable field/);
  assert.deepEqual(states, ['arm', 'disarm']);
  states.length = 0;
  reply = { x: 1, y: 2, selected: true };
  await ax.act(send, input, 'owner', { operation: 'fill', uid, value: 'Paris' }, edit);
  assert.deepEqual(states, ['arm'], 'a selected option stays armed: the page already changed');
  assert.deepEqual(typed, []);
  states.length = 0;
  reply = { x: 1, y: 2 };
  await ax.act(send, input, 'owner', { operation: 'fill', uid, value: 'Ada' }, edit);
  assert.deepEqual(states, ['arm', 'disarm'], 'a text field only gets its text from the input step, which presses');
  assert.deepEqual(typed, [{ type: 'text', text: 'Ada' }]);
  states.length = 0;
  await ax.act(send, input, 'owner', { operation: 'click', uid }, edit).catch(() => {});
  assert.deepEqual(states, [], 'a click never arms');
});

test('a navigation during a read or a pointer glide invalidates the response or press', async () => {
  const ax = new BrowserAccessibility();
  let navigating = false;
  const send = async (method: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'DOM.resolveNode') return { object: { objectId: 'element' } };
    if (method === 'Runtime.callFunctionOn') return { result: { value: { x: 10, y: 20 } } };
    if (method === 'Runtime.releaseObject') return {};
    if (navigating) ax.invalidate();
    return { nodes: [node(1, 'button', 'OK')] };
  };
  const { result } = await ax.snapshot(send, 'owner', '', '', {});
  await assert.rejects(ax.act(send, async (_, verify) => {
    ax.invalidate();
    await verify!();
    assert.fail('a stale click would be dispatched');
  }, 'owner', { operation: 'click', uid: result.elements[0]?.uid }), /Stale/);
  navigating = true;
  await assert.rejects(ax.snapshot(send, 'owner', '', '', {}), /Stale/);
});
