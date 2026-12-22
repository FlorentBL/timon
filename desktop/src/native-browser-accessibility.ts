import { randomBytes, randomInt } from 'node:crypto';
import { BrowserCommandError } from './native-browser-protocol.js';

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>;
type Input = (event: Record<string, unknown>, verify?: () => Promise<void>) => Promise<void>;
/** The gesture's own way to say a field edit may already have happened (see BrowserGesture.arm). */
type Edit = { arm(): void; disarm(): void };
interface FrameTree {
  frame: { id: string; loaderId: string; name?: string };
  childFrames?: FrameTree[];
}
interface AXNode {
  nodeId: string;
  backendDOMNodeId?: number;
  childIds?: string[];
  ignored?: boolean;
  role?: { value: string };
  name?: { value: string };
  properties?: { name: string; value: { value: unknown } }[];
}
interface Reference {
  key: string;
  owner: string;
  frameId: string;
  loaderId: string;
  backendNodeId: number;
}
interface Point { x: number; y: number }
interface SnapshotOptions { role?: string; name?: string; limit?: number; since?: string }
interface Snapshot {
  snapshotId: string; url: string; title: string; text: string; elements: Record<string, unknown>[];
  truncated: boolean; visualFallback?: string;
}

function difference(before: Snapshot, after: Snapshot) {
  const old = new Map(before.elements.map(e => [e.uid, e]));
  const current = new Set(after.elements.map(e => e.uid));
  const removed = [...old.keys()].filter(uid => !current.has(uid));
  const added = after.elements.flatMap((element, index) => old.has(element.uid) ? [] : [{ index, element }]);
  const changed = after.elements.filter(e => old.has(e.uid) && JSON.stringify(old.get(e.uid)) !== JSON.stringify(e));
  const retained = [...old.keys()].filter(uid => current.has(uid));
  const reordered = [...current].filter(uid => old.has(uid)).some((uid, i) => uid !== retained[i]);
  let text;
  if (before.text !== after.text) {
    let start = 0, end = 0;
    const length = Math.min(before.text.length, after.text.length);
    while (start < length && before.text[start] === after.text[start]) start++;
    while (end < length - start && before.text.at(-1 - end) === after.text.at(-1 - end)) end++;
    text = { start, deleteCount: before.text.length - start - end, insert: after.text.slice(start, after.text.length - end) };
  }
  return { snapshotId: after.snapshotId, url: after.url, diff: {
    since: before.snapshotId, added, changed, removed, ...(reordered && { order: [...current] }),
    ...(text && { text }), ...(before.title !== after.title && { title: after.title }),
    ...(before.visualFallback !== after.visualFallback && { visualFallback: after.visualFallback ?? null }),
  } };
}

const controls = new Set(('button link textbox searchbox combobox listbox option menuitem menuitemcheckbox '
  + 'menuitemradio checkbox radio switch slider spinbutton tab treeitem disclosuretriangle togglebutton '
  + 'scrollbar colorwell date datetime time inputtime fileupload').split(' '));
const contexts = new Set(['dialog', 'alertdialog', 'form', 'group', 'navigation', 'region', 'main', 'list', 'table', 'row', 'menu', 'toolbar']);
const states = new Set(['checked', 'pressed', 'selected', 'focused', 'expanded', 'disabled', 'required', 'readonly',
  'invalid', 'multiline', 'level', 'modal', 'live', 'busy', 'hasPopup']);
const MAX_FRAMES = 8;
const MAX_NODES = 12_000;
const MAX_BYTES = 48 * 1024;
const MAX_TEXT = 12_000;
const VISUAL = 'Use take_screenshot and click by x/y if the target is visible.';
const stale = () => new BrowserCommandError('Stale target. Take a new snapshot. ' + VISUAL, 409);

async function frames(send: Send) {
  const { frameTree } = await send('Page.getFrameTree') as { frameTree: FrameTree };
  const queue = [frameTree];
  for (let i = 0; i < queue.length && i < MAX_FRAMES; i++) {
    queue.push(...(queue[i]!.childFrames ?? []).slice(0, MAX_FRAMES + 1 - queue.length));
  }
  return queue.map(({ frame }) => frame);
}

/** One instance per tab. Backend ids are Chromium's, never attributes a page can forge. */
export class BrowserAccessibility {
  private generation = 0;
  private readonly references = new Map<string, Reference>();
  private readonly uids = new Map<string, string>();
  private readonly previous = new Map<string, { key: string; page: Snapshot }>();

  invalidate(): void {
    this.generation++;
    this.references.clear();
    this.uids.clear();
    this.previous.clear();
  }

  private remember(owner: string, frame: FrameTree['frame'], backendNodeId: number): string {
    const key = JSON.stringify([owner, frame.id, frame.loaderId, backendNodeId]);
    let uid = this.uids.get(key);
    if (!uid) {
      // Numeric strings keep old clients working. Never recycle an index after a navigation.
      do { uid = String(randomInt(100_000_000_000_000)); } while (this.references.has(uid));
      this.uids.set(key, uid);
    }
    this.references.delete(uid);
    this.references.set(uid, { key, owner, frameId: frame.id, loaderId: frame.loaderId, backendNodeId });
    if (this.references.size > 4096) {
      const oldest = this.references.keys().next().value!;
      this.uids.delete(this.references.get(oldest)!.key);
      this.references.delete(oldest);
    }
    return uid;
  }

  async snapshot(send: Send, owner: string, url: string, title: string, options: SnapshotOptions) {
    const generation = this.generation;
    const roleFilter = options.role?.trim().toLowerCase();
    const nameFilter = options.name?.trim().toLowerCase();
    const limit = Math.min(250, options.limit ?? 250);
    const elements: Record<string, unknown>[] = [];
    const dialogs: Record<string, unknown>[] = [];
    let text = '';
    let truncated = false;
    let incomplete = false;
    let remaining = MAX_NODES;
    const tree = await frames(send).catch(() => []);
    if (!tree.length || tree.length > MAX_FRAMES) incomplete = true;
    for (const [index, frame] of tree.slice(0, MAX_FRAMES).entries()) {
      if (!remaining) { truncated = true; break; }
      // A subframe can be a separate CDP target. Never attach outside this tab's session.
      const ax = await send('Accessibility.getFullAXTree', { frameId: frame.id, depth: 64 })
        .catch(() => null) as { nodes: AXNode[] } | null;
      if (this.generation !== generation) throw stale();
      if (!ax?.nodes.length) { incomplete = true; continue; }
      const nodes = ax.nodes.slice(0, remaining);
      remaining -= nodes.length;
      if (nodes.length < ax.nodes.length) truncated = true;
      const byId = new Map(nodes.map(node => [node.nodeId, node]));
      const seen = new Set<string>();
      const visit = (id: string, context: string[], editable: boolean, dialog: boolean, depth: number): void => {
        if (seen.has(id)) return;
        const node = byId.get(id);
        if (!node || depth > 64) { truncated = true; return; }
        seen.add(id);
        if (!node.ignored) {
          const role = node.role?.value.toLowerCase() ?? '';
          const label = (node.name?.value ?? '').slice(0, 512).replace(/\s+/g, ' ').trim();
          const props = new Map(node.properties?.map(p => [p.name, p.value.value]));
          dialog ||= role === 'dialog' || role === 'alertdialog';
          // Editable descendants may contain the field value. Only use accessible names and safe states.
          if (!editable && role === 'statictext' && label && !nameFilter && !roleFilter) {
            if (text.length + label.length + 1 > MAX_TEXT || (node.name?.value.length ?? 0) > 512) truncated = true;
            if (text.length < MAX_TEXT) text = (text ? text + '\n' + label : label).slice(0, MAX_TEXT);
          }
          const actionable = controls.has(role) || role !== 'rootwebarea' && (props.get('focusable') === true || !!props.get('editable'));
          const meaningful = actionable || contexts.has(role) && !!label
            || ['heading', 'alert', 'status', 'dialog', 'alertdialog', 'progressbar'].includes(role) || props.has('live');
          if (!editable && (roleFilter ? role === roleFilter : meaningful)
              && (!nameFilter || label.toLowerCase().includes(nameFilter))) {
            // A late modal must remain reachable even after a long list filled the page budget.
            const bucket = dialog ? dialogs : elements;
            if (bucket.length >= limit) truncated = true;
            else {
              const entry: Record<string, unknown> = { role, label: label.slice(0, 160) };
              if (node.backendDOMNodeId && role !== 'statictext' && role !== 'rootwebarea') {
                entry.uid = this.remember(owner, frame, node.backendDOMNodeId);
              }
              if (index) entry.frame = index;
              if (context.length) entry.context = context;
              for (const [key, value] of props) {
                if (states.has(key) && ['boolean', 'number', 'string'].includes(typeof value)) {
                  entry[key] = typeof value === 'string' ? value.slice(0, 40) : value;
                }
              }
              bucket.push(entry);
            }
          }
          if (contexts.has(role) && (label || ['dialog', 'alertdialog', 'form'].includes(role))) {
            context = [...context, (role + ' ' + label).trim().slice(0, 96)].slice(-3);
          }
          editable ||= !!props.get('editable') || role === 'textbox' || role === 'searchbox';
        }
        for (const child of node.childIds ?? []) visit(child, context, editable, dialog, depth + 1);
      };
      visit(nodes[0]!.nodeId, index ? ['frame ' + index + ' ' + (frame.name ?? '').slice(0, 80)] : [], false, false, 0);
    }
    if (generation !== this.generation) throw stale();
    // Reserve room for controls even if the whole page is multi-byte or escaped text.
    while (Buffer.byteLength(JSON.stringify(text)) > MAX_BYTES / 2) {
      text = text.slice(0, Math.floor(text.length * 0.75));
      truncated = true;
    }
    const candidates = dialogs.concat(elements);
    const result = { snapshotId: randomBytes(12).toString('hex'), url: url.slice(0, 2048), title: title.slice(0, 256), text, elements: candidates.slice(0, limit),
      truncated: truncated || incomplete || candidates.length > limit,
      ...(incomplete || !candidates.length ? { visualFallback: VISUAL } : {}) };
    let bytes = Buffer.byteLength(JSON.stringify({ result }));
    while (bytes > MAX_BYTES && result.elements.length) {
      bytes -= Buffer.byteLength(JSON.stringify(result.elements.pop()));
      result.truncated = true;
    }
    const previous = this.previous.get(owner);
    this.previous.delete(owner);
    // Missing ids and clipped trees make removals ambiguous. Never infer them from partial data.
    const ids = new Set(result.elements.map(e => e.uid));
    if (!result.truncated && !ids.has(undefined) && ids.size === result.elements.length) {
      const key = JSON.stringify([roleFilter, nameFilter, limit, tree.map(f => [f.id, f.loaderId])]);
      this.previous.set(owner, { key, page: result });
      if (this.previous.size > 8) this.previous.delete(this.previous.keys().next().value!);
      if (previous?.key === key && previous.page.snapshotId === options.since
          && previous.page.elements.every(e => this.references.has(String(e.uid)))) {
        const delta = { result: difference(previous.page, result) };
        if (Buffer.byteLength(JSON.stringify(delta)) < bytes) return delta;
      }
    }
    return { result };
  }

  async waitTarget(send: Send, owner: string, uid?: string) {
    const generation = this.generation;
    const ref = uid ? this.references.get(uid) : undefined;
    if (uid && (!ref || ref.owner !== owner)) throw stale();
    const tree = await frames(send);
    const frame = ref ? tree.find(f => f.id === ref.frameId && f.loaderId === ref.loaderId) : tree[0];
    if (!frame || generation !== this.generation) throw stale();
    return { frameId: frame.id, backendNodeId: ref?.backendNodeId };
  }

  async act(send: Send, input: Input, owner: string, body: Record<string, unknown>, edit?: Edit) {
    const generation = this.generation;
    const check = () => { if (this.generation !== generation) throw stale(); };
    const resolve = async (uid: unknown, scroll: boolean, value?: string): Promise<Point> => {
      check();
      const ref = this.references.get(String(uid));
      if (!ref || ref.owner !== owner) throw stale();
      try {
        const { frameId, loaderId, backendNodeId } = ref;
        if (!(await frames(send)).some(f => f.id === frameId && f.loaderId === loaderId)) throw stale();
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'timon-target' }) as { executionContextId: number };
        check();
        const { object } = await send('DOM.resolveNode', { backendNodeId, executionContextId }) as { object: { objectId: string } };
        try {
          check();
          // A select is set by the script itself: from here on its outcome may be unknown.
          if (value !== undefined) edit?.arm();
          const reply = await send('Runtime.callFunctionOn', {
            objectId: object.objectId, functionDeclaration: targetScript, returnByValue: true,
            arguments: [{ value: scroll }, { value: value ?? null }],
          }) as { result?: { value?: Point & { error?: string; selected?: boolean } } };
          const point = reply.result?.value;
          // Only a selected option changed the page; a text field was merely focused, its text goes through `input`.
          if (value !== undefined && !point?.selected) edit?.disarm();
          check();
          if (!point) throw stale();
          if (point.error) throw new BrowserCommandError(point.error + ' Take a new snapshot. ' + VISUAL, 409);
          if (value !== undefined && !point.selected) await input({ type: 'text', text: value });
          return point;
        } finally {
          void send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {});
        }
      } catch (error) {
        if (error instanceof BrowserCommandError) throw error;
        throw stale();
      }
    };
    if (body.operation === 'fill' && typeof body.value === 'string' && body.value.length <= 32_768) {
      await resolve(body.uid, true, body.value);
      return;
    }
    if (!['click', 'hover', 'drag'].includes(String(body.operation))) throw new BrowserCommandError('Invalid target operation.');
    const from = await resolve(body.uid, true);
    const to = body.operation === 'drag' ? await resolve(body.toUid, false) : undefined;
    const verify = async (uid: unknown, expected: Point) => {
      const actual = await resolve(uid, false);
      if (actual.x !== expected.x || actual.y !== expected.y) throw stale();
    };
    await input({ type: to ? 'down' : body.operation === 'hover' ? 'move' : 'click',
      x: from.x, y: from.y, natural: true }, () => verify(body.uid, from));
    if (to) {
      let end = from;
      try {
        await input({ type: 'move', x: to.x, y: to.y, buttons: 1, natural: true }, () => verify(body.toUid, to));
        end = to;
      } finally {
        if (this.generation === generation) await input({ type: 'up', x: end.x, y: end.y });
      }
    }
  }
}

// Run in a separate world so the page cannot replace hit testing or intercept a field value.
// Every ancestor frame must confirm the point. An inaccessible or transformed frame needs a visual check.
const targetScript = `function(scroll, value) {
  if (!this.isConnected || this.ownerDocument !== document) return { error: 'Stale target.' };
  if (scroll) this.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
  const rect = this.getBoundingClientRect();
  const left = Math.max(0,rect.left), right = Math.min(innerWidth,rect.right);
  const top = Math.max(0,rect.top), bottom = Math.min(innerHeight,rect.bottom);
  const hidden = { error: 'Target hidden, disabled or covered.' };
  if (!rect.width || !rect.height || right <= left || bottom <= top) return hidden;
  // The centre of a large link can fall on a child or a menu that is not the target: try other
  // points inside the box, top-left first, and keep the first one the target (or a descendant) owns.
  const probe = (x, y) => {
    let el = this;
    while (el) {
      const doc = el.ownerDocument, win = doc.defaultView;
      if (!el.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
          el.closest('[inert],[aria-hidden="true"],[aria-disabled="true"]') || el.matches(':disabled')) return null;
      let hit = doc.elementFromPoint(x,y);
      while (hit?.shadowRoot && !el.contains(hit)) {
        const inner = hit.shadowRoot.elementFromPoint(x,y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      if (!el.contains(hit)) return null;
      if (win === win.top) break;
      el = win.frameElement;
      if (!el || el.ownerDocument.defaultView.getComputedStyle(el).transform !== 'none') return null;
      const bounds = el.getBoundingClientRect();
      x += bounds.left + el.clientLeft;
      y += bounds.top + el.clientTop;
    }
    return { x, y };
  };
  let found = null;
  for (const [fx, fy] of [[.5,.5],[.25,.25],[.5,.25],[.25,.5],[.75,.25],[.25,.75],[.5,.75],[.75,.5],[.75,.75]]) {
    found = probe(left + (right - left) * fx, top + (bottom - top) * fy);
    if (found) break;
  }
  if (!found) return hidden;
  const x = found.x, y = found.y;
  if (value !== null) {
    if (this.tagName === 'SELECT') {
      const option = Array.from(this.options).find(o => o.value === value || o.text.trim() === value);
      if (!option || option.matches(':disabled')) return { error: 'No matching enabled option.' };
      this.value = option.value;
      this.dispatchEvent(new Event('input',{bubbles:true}));
      this.dispatchEvent(new Event('change',{bubbles:true}));
      return { x,y,selected:true };
    }
    if (this.readOnly || !(this.tagName === 'TEXTAREA' || this.tagName === 'INPUT' &&
        ['text','password','search','email','tel','url','number'].includes(this.type) || this.isContentEditable))
      return { error: 'Not an editable field.' };
    this.focus();
    if (this.isContentEditable) getSelection().selectAllChildren(this);
    else this.select();
    if (!this.isConnected || this.getRootNode().activeElement !== this) return { error: 'Field lost focus.' };
  }
  return {x,y};
}`;
