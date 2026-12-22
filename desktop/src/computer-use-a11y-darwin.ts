/**
 * Accessibility backend for macOS: the AXUIElement API, reached from JXA through `osascript`.
 * The script is fixed text; what the agent chose (window, path, action, value) travels as one JSON
 * argument, so nothing it sends is ever interpreted as code. The answer is one JSON line.
 *
 * Electron and Chromium build their tree only when asked: `AXManualAccessibility` is set on the
 * application element before it is read. Positions are in screen points, which is what the contract
 * wants from a backend (the service converts them to the frame of the last capture).
 */
import { A11yError, A11Y_ACTIONS, requireA11yIdentity, type A11yAction, type A11yActArgs, type A11yBackend, type A11yBounds, type A11yCheck, type A11yRawNode, type A11yRawTree, type A11yTargetPath, type A11yTreeArgs } from './computer-use-a11y.js';
import { MAC_TRUST_SCRIPT, macCommand, type Exec } from './computer-use-input.js';
import { MAC_PICK_WINDOW_JS } from './computer-use-windows.js';

/**
 * The one-shot reader and the approval worker share the same tree and action implementations.
 */
const MAC_A11Y_LIB = `
ObjC.import('ApplicationServices');
ObjC.import('CoreGraphics');
ObjC.import('CoreFoundation');
${MAC_PICK_WINDOW_JS}
const NODE_BUDGET_MS = 6000;
function attr(el, name) {
  const ref = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(name), ref) !== 0 || !ref[0]) return null;
  return ObjC.castRefToObject(ref[0]);
}
function str(el, name) {
  const v = attr(el, name);
  if (v === null) return '';
  const u = ObjC.unwrap(v);
  return typeof u === 'string' ? u : (typeof u === 'number' || typeof u === 'boolean' ? String(u) : '');
}
function settable(el, name) {
  const ref = Ref();
  return $.AXUIElementIsAttributeSettable(el, $(name), ref) === 0 && ref[0] === true;
}
function point(el, name, a, b) {
  const v = attr(el, name);
  if (v === null) return null;
  const m = String(ObjC.unwrap(v.description)).match(new RegExp(a + ':(-?[0-9.]+) ' + b + ':(-?[0-9.]+)'));
  return m ? [Number(m[1]), Number(m[2])] : null;
}
function childrenOf(el, name) {
  const list = attr(el, name);
  if (list === null) return [];
  const out = [];
  const count = Number(list.count);
  for (let i = 0; i < count; i++) out.push(list.objectAtIndex(i));
  return out;
}
function children(el) { return childrenOf(el, 'AXChildren'); }
function actionNames(el) {
  const ref = Ref();
  if ($.AXUIElementCopyActionNames(el, ref) !== 0 || !ref[0]) return [];
  return ObjC.deepUnwrap(ObjC.castRefToObject(ref[0])) || [];
}
function describe(el, path) {
  const role = str(el, 'AXRole');
  const sub = str(el, 'AXSubrole');
  const name = str(el, 'AXTitle') || str(el, 'AXDescription') || str(el, 'AXPlaceholderValue') || (role === 'AXStaticText' ? '' : str(el, 'AXLabel'));
  const textual = ['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSlider', 'AXStaticText', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton'].indexOf(role) >= 0;
  const value = textual && sub !== 'AXSecureTextField' ? str(el, 'AXValue') : '';
  const names = actionNames(el);
  const actions = [];
  if (names.indexOf('AXPress') >= 0) actions.push('press');
  if (names.indexOf('AXShowMenu') >= 0) actions.push('show_menu');
  if (names.indexOf('AXScrollToVisible') >= 0) actions.push('scroll_into_view');
  if (settable(el, 'AXFocused')) actions.push('focus');
  if (textual && role !== 'AXStaticText' && settable(el, 'AXValue')) actions.push('set_value');
  if (attr(el, 'AXExpanded') !== null) { actions.push('expand'); actions.push('collapse'); }
  if (settable(el, 'AXSelected')) actions.push('select');
  const enabledRaw = attr(el, 'AXEnabled');
  const focusedRaw = attr(el, 'AXFocused');
  const node = { path, role, sub, name, value, enabled: enabledRaw === null ? true : Boolean(ObjC.unwrap(enabledRaw)), actions };
  if (focusedRaw !== null && ObjC.unwrap(focusedRaw) === true) node.focused = true;
  const pos = point(el, 'AXPosition', 'x', 'y');
  const size = point(el, 'AXSize', 'w', 'h');
  if (pos && size) node.bounds = { x: pos[0], y: pos[1], width: size[0], height: size[1] };
  return node;
}
function readTree(root, maxDepth, maxNodes) {
  const nodes = [];
  let truncated = false;
  const started = Date.now();
  const visit = (el, path, depth) => {
    if (nodes.length >= maxNodes || Date.now() - started > NODE_BUDGET_MS) { truncated = true; return; }
    nodes.push(describe(el, path));
    if (depth + 1 >= maxDepth) { if (children(el).length > 0) truncated = true; return; }
    const kids = children(el);
    for (let i = 0; i < kids.length; i++) visit(kids[i], path + '.' + i, depth + 1);
  };
  visit(root, '0', 0);
  return { ok: true, truncated, nodes };
}
function walk(win, path) {
  let el = win;
  const steps = path.split('.').slice(1);
  for (const step of steps) {
    const kids = children(el);
    const index = Number(step);
    if (index >= kids.length) return null;
    el = kids[index];
  }
  return el;
}
function ownedBy(el, pid) {
  const owner = Ref();
  return $.AXUIElementGetPid(el, owner) === 0 && Number(owner[0]) === pid;
}
function act(el, action, value) {
  const names = actionNames(el);
  const possible = describe(el, '0').actions;
  const unsupported = () => JSON.stringify({ error: 'unsupported', actions: possible });
  if (possible.indexOf(action) < 0) return unsupported();
  const yes = $.kCFBooleanTrue;
  const no = $.kCFBooleanFalse;
  let code = 0;
  if (action === 'press') code = $.AXUIElementPerformAction(el, $('AXPress'));
  else if (action === 'show_menu') code = $.AXUIElementPerformAction(el, $('AXShowMenu'));
  else if (action === 'scroll_into_view') code = $.AXUIElementPerformAction(el, $('AXScrollToVisible'));
  else if (action === 'focus') code = $.AXUIElementSetAttributeValue(el, $('AXFocused'), yes);
  else if (action === 'set_value') code = $.AXUIElementSetAttributeValue(el, $('AXValue'), $(value));
  else if (action === 'select') code = $.AXUIElementSetAttributeValue(el, $('AXSelected'), yes);
  else if (action === 'expand') code = $.AXUIElementSetAttributeValue(el, $('AXExpanded'), yes);
  else if (action === 'collapse') code = $.AXUIElementSetAttributeValue(el, $('AXExpanded'), no);
  return code === 0 ? JSON.stringify({ ok: true }) : JSON.stringify({ error: 'failed', code: Number(code) });
}
function runRequest(req, approvals) {
  const strict = req.op === 'prepare' || req.identity !== undefined;
  const stale = JSON.stringify({ error: 'stale' });
  if (strict && !approvals) return stale;
  const held = req.identity !== undefined ? approvals.get(req.identity) : null;
  if (req.identity !== undefined) {
    approvals.delete(req.identity);
    if (!held || held.until <= Date.now()) return stale;
  }
  const app = $.AXUIElementCreateApplication(req.pid);
  // Electron and Chromium only build their tree when an assistive client says it is there.
  $.AXUIElementSetAttributeValue(app, $('AXManualAccessibility'), $.kCFBooleanTrue);
  const win = pickWindow(app, req.pid, req.number, strict);
  if (win === null) return stale;
  if (req.op === 'tree') return JSON.stringify(readTree(win, req.maxDepth, req.maxNodes));
  const el = walk(win, req.path);
  if (el === null) return stale;
  if (strict && (!ownedBy(win, req.pid) || !ownedBy(el, req.pid))) return stale;
  if (req.op === 'prepare') {
    if (!str(el, 'AXRole')) return stale;
    for (const [id, entry] of approvals) {
      if (entry.until <= Date.now()) approvals.delete(id);
    }
    if (approvals.size >= 64) return stale;
    const identity = ObjC.unwrap($.NSUUID.UUID.UUIDString);
    approvals.set(identity, { win, el, until: Date.now() + 45000 });
    return JSON.stringify({ identity });
  }
  // Keep the native references alive across requests: an AXIdentifier or a name can be reused.
  if (held && (!$.CFEqual(win, held.win) || !$.CFEqual(el, held.el) || !str(held.el, 'AXRole') || held.until <= Date.now())) return stale;
  return act(el, req.action, req.value || '');
}
`.trim();
export const MAC_A11Y_SCRIPT = MAC_A11Y_LIB + '\nfunction run(argv) { return runRequest(JSON.parse(argv[0])); }';

// Keep AX references only for pending confirmations. The one-shot reader fails closed if this worker is unavailable.
const MAC_A11Y_APPROVAL_WORKER = MAC_A11Y_LIB + String.raw`
ObjC.import('Foundation');
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  const output = $.NSFileHandle.fileHandleWithStandardOutput;
  const send = (line) => output.writeData($(line + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
  const approvals = new Map();
  let pending = '';
  send('ready');
  for (;;) {
    const data = input.availableData;
    if (Number(data.length) === 0) return;
    pending += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
    for (let newline = pending.indexOf('\n'); newline >= 0; newline = pending.indexOf('\n')) {
      try { send(runRequest(JSON.parse(pending.slice(0, newline)), approvals)); }
      catch (_) { send('{"error":"failed"}'); }
      pending = pending.slice(newline + 1);
    }
  }
}
`;

const ROLES: Readonly<Record<string, string>> = {
  AXButton: 'button', AXTextField: 'textfield', AXSearchField: 'textfield', AXTextArea: 'textarea', AXCheckBox: 'checkbox',
  AXRadioButton: 'radio', AXComboBox: 'combobox', AXPopUpButton: 'combobox', AXMenuButton: 'combobox', AXList: 'list', AXOutline: 'list',
  AXBrowser: 'list', AXMenu: 'menu', AXMenuItem: 'menuitem', AXMenuBarItem: 'menuitem', AXMenuBar: 'menubar', AXTabGroup: 'tablist',
  AXLink: 'link', AXImage: 'image', AXStaticText: 'text', AXGroup: 'group', AXSplitGroup: 'group', AXScrollArea: 'group',
  AXWindow: 'window', AXToolbar: 'toolbar', AXTable: 'table', AXRow: 'row', AXCell: 'cell', AXSlider: 'slider', AXScrollBar: 'scrollbar',
};

/** The contract's role for an AX role and subrole; a tab is a radio button or button with the tab subrole. */
export function macRole(role: string, subrole: string): string {
  if (subrole === 'AXTabButton') return 'tab';
  return ROLES[role] ?? 'other';
}

const isAction = (text: unknown): text is A11yAction => typeof text === 'string' && (A11Y_ACTIONS as readonly string[]).includes(text);
const text = (value: unknown): string => typeof value === 'string' ? value : '';

function parseBounds(value: unknown): A11yBounds | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const b = value as Record<string, unknown>;
  return [b.x, b.y, b.width, b.height].every((n) => typeof n === 'number' && Number.isFinite(n))
    ? { x: b.x as number, y: b.y as number, width: b.width as number, height: b.height as number } : undefined;
}

function parseNode(value: unknown): A11yRawNode | null {
  if (typeof value !== 'object' || value === null) return null;
  const n = value as Record<string, unknown>;
  if (typeof n.path !== 'string') return null;
  const node: A11yRawNode = {
    path: n.path, role: macRole(text(n.role), text(n.sub)), name: text(n.name), enabled: n.enabled !== false,
    actions: Array.isArray(n.actions) ? n.actions.filter(isAction) : [],
  };
  // A password field is named, never read: whatever a reader returned as its value is dropped.
  if (text(n.value) !== '' && text(n.sub) !== 'AXSecureTextField') node.value = text(n.value);
  if (n.focused === true) node.focused = true;
  const bounds = parseBounds(n.bounds);
  if (bounds) node.bounds = bounds;
  return node;
}

/** `pid:CGWindowNumber`, the id list_windows gives. */
function splitWindowId(windowId: string): { pid: number; number: number } {
  const match = /^(\d{1,10}):(\d{1,10})$/.exec(windowId);
  if (!match) throw new A11yError('stale', 'That window id is not one of this system.');
  return { pid: Number(match[1]), number: Number(match[2]) };
}

async function runScript(exec: Exec, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  let stdout: string;
  const command = macCommand(MAC_A11Y_SCRIPT, request);
  if (request.op === 'prepare' || request.identity !== undefined) {
    // ASCII keeps a pipe read from splitting the UTF-8 bytes of a single character.
    const input = JSON.stringify(request).replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    command.worker = { args: macCommand(MAC_A11Y_APPROVAL_WORKER).args, input, reply: true };
  }
  try { stdout = (await exec(command)).stdout; }
  catch { throw new A11yError('failed', 'The accessibility service could not be reached.'); }
  try {
    const parsed: unknown = JSON.parse(stdout.trim().split('\n').pop() ?? '');
    if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>;
  } catch { /* falls through */ }
  throw new A11yError('failed', 'The accessibility read returned something unreadable.');
}

export function darwinA11yBackend(exec: Exec): A11yBackend {
  return {
    async probe(): Promise<A11yCheck> {
      try {
        return (await exec(macCommand(MAC_TRUST_SCRIPT))).stdout.trim() === 'true' ? 'ok' : 'missing';
      } catch { return 'missing'; }
    },
    async tree(args: A11yTreeArgs): Promise<A11yRawTree> {
      const { pid, number } = splitWindowId(args.windowId);
      const answer = await runScript(exec, { op: 'tree', pid, number, maxDepth: args.maxDepth, maxNodes: args.maxNodes });
      if (answer.error === 'stale') throw new A11yError('stale', 'That window is gone.');
      if (answer.ok !== true || !Array.isArray(answer.nodes)) throw new A11yError('failed', 'The accessibility tree could not be read.');
      const nodes = answer.nodes.map(parseNode).filter((n): n is A11yRawNode => n !== null);
      return { truncated: answer.truncated === true, nodes };
    },
    async prepareTarget(args: A11yTargetPath): Promise<string> {
      const { pid, number } = splitWindowId(args.windowId);
      if (pid !== args.pid) throw new A11yError('target_changed', 'The accessibility window changed.');
      return requireA11yIdentity((await runScript(exec, { op: 'prepare', pid, number, path: args.path })).identity);
    },
    async act(args: A11yActArgs): Promise<void> {
      const { pid, number } = splitWindowId(args.windowId);
      if (args.approval && pid !== args.approval.pid) throw new A11yError('target_changed', 'The accessibility window changed.');
      const answer = await runScript(exec, { op: 'act', pid, number, path: args.path, action: args.action,
        ...(args.value === undefined ? {} : { value: args.value }), ...(args.approval ? { identity: args.approval.identity } : {}) });
      if (answer.ok === true) return;
      if (answer.error === 'stale') throw new A11yError('stale', 'That element is gone.');
      if (answer.error === 'unsupported') {
        const possible = Array.isArray(answer.actions) ? answer.actions.filter(isAction) : [];
        throw new A11yError('unsupported', `The element cannot ${args.action}.`, possible);
      }
      throw new A11yError('failed', `The element refused ${args.action}.`);
    },
  };
}
