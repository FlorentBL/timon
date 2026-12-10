// The only module of the autonomous agents that talks to chrome.debugger (CDP 1.3): real mouse and keyboard
// events, screenshots, and javascript_exec. Attached on demand, detached after 30 s without a command.
// Adapted from "Timon in Chrome" (MIT, Florent BL); javascript_exec runs in an ISOLATED WORLD here (see below).
import { createDebugLog } from './debug.js';

export const IDLE_DETACH_MS = 30_000;
export const COMMAND_TIMEOUT_MS = 25_000;
const MAIN = 'main';
// Only the frames of the page: workers are of no use to an agent. The same call is made in every frame session, for nested ones.
// The page's console is recorded from the moment a tab is attached (agents/debug.js keeps it, a few hundred entries, in memory);
// the network only once an agent asks for it (startNetwork), because Network.enable makes Chrome report every request.
const NETWORK_BUFFERS = { maxTotalBufferSize: 5_000_000, maxResourceBufferSize: 1_000_000 };
const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }, { exclude: true }] };

export function createAgentCdp({ api = chrome.debugger, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
  const debug = createDebugLog({ now });
  const attached = new Map(); // tabId -> idle timer
  const worlds = new Map(); // tabId -> Map(world key -> execution context id of the isolated world); the key is MAIN or a frame id
  const oopifs = new Map(); // tabId -> Map(frameId -> sessionId) of the frames that live in another process (cross-site iframes)
  const dialogs = new Map(); // tabId -> the JavaScript dialog (alert, confirm, prompt, beforeunload) open on the tab, with the session it opened in
  const dialogWaiters = new Set(); // callbacks of the commands that wait for a dialog to open

  const idle = (tabId) => {
    clearTimer(attached.get(tabId));
    const timer = setTimer(() => detach(tabId, { force: false }), IDLE_DETACH_MS);
    timer?.unref?.(); // Node (the tests) must not wait for it; in the service worker the timer is a number
    attached.set(tabId, timer);
  };
  async function detach(tabId, { force = true } = {}) {
    // A dialog stays open without us: detaching would lose track of it, and the next command would hang on the tab.
    // The same for a tab whose network is recorded: the debugger is what brings the requests, and a gap in them would mislead.
    if (!force && (dialogs.has(tabId) || debug.isRecording(tabId))) { idle(tabId); return; }
    clearTimer(attached.get(tabId));
    attached.delete(tabId);
    worlds.delete(tabId);
    oopifs.delete(tabId);
    dialogs.delete(tabId);
    debug.detached(tabId);
    await api.detach({ tabId }).catch(() => {});
  }
  async function ensure(tabId) {
    if (!attached.has(tabId)) {
      try { await api.attach({ tabId }, '1.3'); } catch (e) { if (!/already attached/i.test(String(e?.message))) throw e; }
      attached.set(tabId, null);
      // Chrome replays the console it holds when the domain is switched on: the copy of an earlier attachment would show it twice.
      debug.resetConsole(tabId);
      // Page events (dialogs) only flow once the page domain is on. A dialog already open is reported again by Chrome.
      await api.sendCommand({ tabId }, 'Page.enable', {}).catch(() => {});
      // A window behind the person's own is occluded: Chrome then holds every input event until its 5 s timer fires
      // (a click took 5 s, a ten-step drag a minute). With focus emulation the page behaves as the focused one.
      await api.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      // Iframes of another site live in another process: only a session of their own can read them (see frames()).
      await api.sendCommand({ tabId }, 'Target.setAutoAttach', AUTO_ATTACH).catch(() => {});
      // console.* calls and uncaught exceptions (Runtime), and what the browser itself reports: CSP, CORS, failed loads (Log).
      await api.sendCommand({ tabId }, 'Runtime.enable', {}).catch(() => {});
      await api.sendCommand({ tabId }, 'Log.enable', {}).catch(() => {});
    }
    idle(tabId);
  }

  // A dialog blocks the page's thread: Input.* commands do not return until it is answered, Runtime.* never do. So an
  // input command stops waiting the moment a dialog opens (the dialog is the result), and is not sent at all while one is open.
  const inputRace = (tabId, start) => new Promise((resolve, reject) => {
    const opened = () => { dialogWaiters.delete(opened); resolve({ dialogOpened: true }); };
    opened.tabId = tabId;
    dialogWaiters.add(opened); // before the command goes out: the event may come back at once
    start().then((v) => { dialogWaiters.delete(opened); resolve(v); }, (e) => { dialogWaiters.delete(opened); reject(e); });
  });
  // A page that stops answering (a dialog we did not see, a hung renderer) ends in an error naming the command, not in a silent wait.
  const command = (tabId, method, params, sessionId) => new Promise((resolve, reject) => {
    const timer = setTimer(() => reject(new Error(`Chrome did not answer ${method} within ${COMMAND_TIMEOUT_MS / 1000} s: the page may be blocked (a dialog, a hung script).`)), COMMAND_TIMEOUT_MS);
    timer?.unref?.();
    api.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params).then((v) => { clearTimer(timer); resolve(v); }, (e) => { clearTimer(timer); reject(e); });
  });
  /** `sessionId` addresses a frame that lives in another process (frames()); without it the command goes to the page itself. */
  const send = async (tabId, method, params = {}, sessionId = null) => {
    await ensure(tabId);
    if (!method.startsWith('Input.dispatch') && method !== 'Input.insertText') return command(tabId, method, params, sessionId);
    if (dialogs.has(tabId)) return { dialogOpened: true };
    return inputRace(tabId, () => command(tabId, method, params, sessionId));
  };

  // DevTools closed the session, or the tab went: what was cached is stale.
  const onDetach = (source) => { debug.detached(source.tabId); clearTimer(attached.get(source.tabId)); attached.delete(source.tabId); worlds.delete(source.tabId); oopifs.delete(source.tabId); dialogs.delete(source.tabId); };

  /** The dialog open on the tab ({ type, message, defaultPrompt, url }), or null. Only tabs we are attached to are known. */
  const dialog = (tabId) => dialogs.get(tabId) ?? null;
  /** Attaches to the tab (the page domain on) so that a dialog already open is known before a command is sent. */
  const watch = (tabId) => ensure(tabId);
  /** The dialog was answered by us: forget it now, Chrome's own closing event may come a moment later. */
  const closeDialog = (tabId) => { dialogs.delete(tabId); };
  /** The refusal a tool gives instead of waiting on a tab that a dialog blocks. */
  function dialogError(tabId) {
    const d = dialogs.get(tabId);
    if (!d) return null;
    const message = String(d.message ?? '').replace(/\s+/g, ' ').slice(0, 300);
    return new Error(`A ${d.type} dialog is open on this tab: "${message}". Answer it with handle_dialog (accept or dismiss) first.`);
  }

  const worldsOf = (tabId) => { let m = worlds.get(tabId); if (!m) { m = new Map(); worlds.set(tabId, m); } return m; };
  const oopifsOf = (tabId) => { let m = oopifs.get(tabId); if (!m) { m = new Map(); oopifs.set(tabId, m); } return m; };

  /**
   * Runs code in an isolated world of a frame: it sees the DOM, but not the page's own JavaScript variables, and the
   * page's scripts cannot see or alter it. Inspection, not a way to drive the page's code. The world is gone after
   * a navigation: it is made again once. `frame` is an entry of frames() (null: the page's main frame); a frame of
   * another process is reached through its own session.
   */
  async function evaluate(tabId, expression, { byValue = true, frame = null } = {}) {
    const key = frame?.id ?? MAIN;
    const sessionId = frame?.sessionId ?? null;
    for (let attempt = 0; ; attempt += 1) {
      let contextId = worldsOf(tabId).get(key);
      if (contextId === undefined) {
        const frameId = frame?.id ?? (await send(tabId, 'Page.getFrameTree')).frameTree.frame.id;
        ({ executionContextId: contextId } = await send(tabId, 'Page.createIsolatedWorld', { frameId, worldName: 'timon-agent', grantUniveralAccess: false /* sic: CDP spells it this way */ }, sessionId));
        worldsOf(tabId).set(key, contextId);
      }
      try {
        return await send(tabId, 'Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: byValue, replMode: true, timeout: 15000 }, sessionId);
      } catch (err) {
        worldsOf(tabId).delete(key);
        if (attempt === 1 || !/context|world|not found/i.test(String(err?.message))) throw err;
      }
    }
  }

  /**
   * Runs a self-contained function (agents/page-scripts.js) in the isolated world of `frame` (null: the main frame) and
   * returns its value. This is what chrome.scripting.executeScript used to do, but over the debugger: scripting needs a
   * host permission for the site (the extension holds none beyond loopback, and never asks for <all_urls>), the debugger
   * does not. A function that throws is an error for the agent, not a silent undefined.
   */
  async function inFrame(tabId, frame, func, ...args) {
    const r = await evaluate(tabId, `(${func.toString()})(...${JSON.stringify(args)})`, { frame });
    if (r.exceptionDetails) throw new Error(`Page script failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result?.value;
  }
  const inPage = (tabId, func, ...args) => inFrame(tabId, null, func, ...args);

  /**
   * The DOM node (backendNodeId) a page script returns, for the commands that name a node instead of a coordinate
   * (DOM.setFileInputFiles). The script runs in the same isolated world, so it finds the elements behind a ref. The
   * node id only means something to the session of its frame: send the command with `frame.sessionId`.
   * Null when it returns nothing.
   */
  async function nodeIn(tabId, frame, func, ...args) {
    const r = await evaluate(tabId, `(${func.toString()})(...${JSON.stringify(args)})`, { byValue: false, frame });
    if (r.exceptionDetails) throw new Error(`Page script failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    const objectId = r.result?.objectId;
    if (!objectId) return null;
    const sessionId = frame?.sessionId ?? null;
    try {
      const { node } = await send(tabId, 'DOM.describeNode', { objectId }, sessionId);
      return node?.backendNodeId ?? null;
    } finally {
      await send(tabId, 'Runtime.releaseObject', { objectId }, sessionId).catch(() => {});
    }
  }
  const nodeOf = (tabId, func, ...args) => nodeIn(tabId, null, func, ...args);

  /**
   * Every frame of the page: { mainId, list: [{ id, parentId, url, origin, name, sessionId, rootId }] }. The page's own
   * tree holds the frames of its process; a frame of another site (a payment form, an editor) is in no tree of the
   * page and has a session of its own (Target.setAutoAttach, see ensure), whose tree starts at that frame. `sessionId`
   * is null for the page's session; `rootId` is the frame that starts the tree the frame belongs to.
   */
  async function frames(tabId) {
    const found = new Map();
    const take = (node, sessionId, rootId) => {
      const f = node.frame;
      found.set(f.id, { id: f.id, parentId: f.parentId ?? null, url: f.url ?? '', origin: f.securityOrigin ?? '', name: f.name ?? '', sessionId, rootId });
      for (const child of node.childFrames ?? []) take(child, sessionId, rootId);
    };
    const { frameTree } = await send(tabId, 'Page.getFrameTree');
    take(frameTree, null, frameTree.frame.id);
    const known = oopifsOf(tabId);
    await Promise.all([...known].map(async ([frameId, sessionId]) => {
      try {
        const r = await send(tabId, 'Page.getFrameTree', {}, sessionId);
        take(r.frameTree, sessionId, r.frameTree.frame.id);
      } catch { known.delete(frameId); } // the frame navigated away or went: its session is gone
    }));
    return { mainId: frameTree.frame.id, list: [...found.values()] };
  }

  /**
   * Where the frame's top-left corner is in the page's viewport (CSS px), to turn a point of the frame into a point the
   * mouse can be sent to. The corner of the <iframe> is measured in the viewport of the frame's own process root
   * (the page, or the cross-site frame that holds it), which is then placed in the page the same way.
   */
  async function frameOffset(tabId, frame, all = null) {
    const byId = all ?? new Map((await frames(tabId)).list.map((f) => [f.id, f]));
    const measure = async (f, depth) => {
      if (!f.parentId || depth > 16) return { x: 0, y: 0 };
      const parent = byId.get(f.parentId);
      if (!parent) throw new Error('The frame left the page: read the page again with read_page or find.');
      const { backendNodeId } = await send(tabId, 'DOM.getFrameOwner', { frameId: f.id }, parent.sessionId);
      const { model } = await send(tabId, 'DOM.getBoxModel', { backendNodeId }, parent.sessionId);
      const base = parent.sessionId ? await measure(byId.get(parent.rootId) ?? parent, depth + 1) : { x: 0, y: 0 };
      return { x: model.content[0] + base.x, y: model.content[1] + base.y };
    };
    return measure(frame, 0);
  }

  /** Starts recording the tab's requests. True when it was not recording (what was loaded before is then not in the list). */
  async function startNetwork(tabId) {
    await ensure(tabId);
    if (!debug.startNetwork(tabId)) return false;
    try {
      await command(tabId, 'Network.enable', NETWORK_BUFFERS);
      // Requests of cross-site iframes are reported by their own sessions.
      await Promise.all([...oopifsOf(tabId).values()].map((sessionId) => command(tabId, 'Network.enable', NETWORK_BUFFERS, sessionId).catch(() => {})));
    } catch (e) { debug.detached(tabId); throw e; }
    return true;
  }
  /** Empties the console list, and Chrome's own copy of it, which a new attachment would replay. */
  async function clearConsole(tabId) {
    debug.clearConsole(tabId);
    if (attached.has(tabId)) await command(tabId, 'Runtime.discardConsoleEntries', {}).catch(() => {});
  }
  /** The response body of a recorded request ({ body, base64Encoded }), asked of the session the request went through. */
  const responseBody = (tabId, entry) => send(tabId, 'Network.getResponseBody', { requestId: entry.requestId }, entry.sessionId);
  /** The tab is gone, or the agent stopped: its console and requests are forgotten. */
  const forget = (tabId) => debug.forget(tabId);

  // Events of the debugger (Page.fileChooserOpened): chrome.debugger has one listener for every tab.
  const waiters = new Set();
  api.onEvent?.addListener((source, method, params) => {
    debug.onEvent(source.tabId, source.sessionId ?? null, method, params);
    if (method === 'Page.javascriptDialogOpening') {
      // `sessionId` is the frame of another process the dialog opened in (null: the page itself): it is the one to answer it.
      dialogs.set(source.tabId, { type: params?.type ?? 'alert', message: params?.message ?? '', defaultPrompt: params?.defaultPrompt ?? '', url: params?.url ?? '', sessionId: source.sessionId ?? null });
      for (const w of [...dialogWaiters]) if (w.tabId === source.tabId) w();
    } else if (method === 'Page.javascriptDialogClosed') {
      // Only the session that opened it closes it: a stale event of another frame must not forget a dialog still open.
      if ((dialogs.get(source.tabId)?.sessionId ?? null) === (source.sessionId ?? null)) dialogs.delete(source.tabId);
    } else if (method === 'Target.attachedToTarget' && params?.targetInfo?.type === 'iframe' && params.sessionId) {
      // A frame of another site: remembered by its frame id (the target id is the frame id), and its own children, which may
      // be of yet another site, are attached to in turn.
      oopifsOf(source.tabId).set(params.targetInfo.targetId, params.sessionId);
      api.sendCommand({ tabId: source.tabId, sessionId: params.sessionId }, 'Target.setAutoAttach', AUTO_ATTACH)?.catch?.(() => {});
      // Page events (a dialog the frame opens) only flow from a session whose page domain is on, as for the page itself.
      api.sendCommand({ tabId: source.tabId, sessionId: params.sessionId }, 'Page.enable', {})?.catch?.(() => {});
      for (const domain of ['Runtime.enable', 'Log.enable']) api.sendCommand({ tabId: source.tabId, sessionId: params.sessionId }, domain, {})?.catch?.(() => {});
      if (debug.isRecording(source.tabId)) api.sendCommand({ tabId: source.tabId, sessionId: params.sessionId }, 'Network.enable', NETWORK_BUFFERS)?.catch?.(() => {});
    } else if (method === 'Target.detachedFromTarget' && params?.sessionId) {
      const known = oopifs.get(source.tabId);
      for (const [frameId, sessionId] of known ?? []) if (sessionId === params.sessionId) known.delete(frameId);
      // A frame that goes takes its dialog with it: nobody could answer it any more.
      if (dialogs.get(source.tabId)?.sessionId === params.sessionId) dialogs.delete(source.tabId);
    }
    for (const w of [...waiters]) w(source.tabId, method, params, source.sessionId ?? null);
  });
  /**
   * Resolves with the params of the next `method` event of the tab (plus `sessionId`: the frame of another process it
   * came from, null for the page); rejects after `ms`. `cancel()` abandons it silently.
   */
  function waitForEvent(tabId, method, ms, timeoutMessage = `${method} did not happen in time.`) {
    let cancel = () => {};
    const promise = new Promise((resolve, reject) => {
      const listener = (id, name, params, sessionId) => { if (id === tabId && name === method) { cancel(); resolve({ ...(params ?? {}), sessionId }); } };
      const timer = setTimer(() => { cancel(); reject(new Error(timeoutMessage)); }, ms);
      cancel = () => { clearTimer(timer); waiters.delete(listener); };
      waiters.add(listener);
    });
    return { promise, cancel: () => cancel() };
  }

  return { debug, startNetwork, clearConsole, responseBody, forget, send, detach, onDetach, dialog, dialogError, watch, closeDialog, evaluate, inPage, inFrame, nodeOf, nodeIn, frames, frameOffset, waitForEvent, attached: () => [...attached.keys()] };
}
