import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserAccessibility } from './native-browser-accessibility.js';

const frame = { id: 'main', loaderId: 'document' };
const node = (id: number, role: string, name: string, children: number[] = []) => ({
  nodeId: String(id), backendDOMNodeId: id, role: { value: role }, name: { value: name }, childIds: children.map(String),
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
