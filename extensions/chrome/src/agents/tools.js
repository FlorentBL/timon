// The eighteen tools an agent calls in its own Chrome window (list_profiles and switch_profile are the daemon's).
// Same names and results as "Timon in Chrome" (MIT, Florent BL), which this extension absorbs.
// Every tool checks the site first; nothing here ever types in a password field.
import { AccessError } from './access.js';
import { parseKeys, parseRef, frameOriginOf, frameSiteOf, truncate } from './lib.js';
import { pageText, snapshot, refCenter, refLink, setValue, isPasswordFocused, hasPasswordField, inspectFileTarget, fileTargetElement, refForSelector, refAtPoint, waitProbe } from './page-scripts.js';
import { describeDownload } from './downloads.js';
import { describeConsole, describeRequest, describeRequestDetail, describeBody } from './debug.js';

const SCREENSHOT_MAX_WIDTH = 1280;
const FILE_CHOOSER_WAIT_MS = 10_000;
const DRAG_STEPS = 10;
const MAX_FRAMES = 16; // iframes read per page: beyond that they are ads and trackers, and each one costs a round trip
const MAX_ITEMS = 500; // posts of a feed get_page_text returns, at most
const FEED_WAIT_MS = 5000; // how long get_page_text waits for a feed that has not drawn its posts yet
const FEED_POLL_MS = 300;
const DOWNLOAD_POLL_MS = 250;
const DOWNLOAD_MAX_S = 90; // the daemon gives up on a command at 120 s, and the extension stops 10 s before
const DOWNLOAD_DEFAULT_S = 30;
const CONSOLE_SHOWN = 100;
const NETWORK_SHOWN = 50;
const NETWORK_KEPT = 500;
const HIDDEN_BODY = '[hidden]';
const WAIT_POLL_MS = 250;
const WAIT_MAX_S = 60;
const WAIT_DEFAULT_S = 10;
const PASSWORD_PROMPT = /pass(word|code|phrase)|mot de passe|\bpin\b|\bcvv\b|secret|token|api.?key|card number|credit card|\bssn\b|social security|\biban\b/i;
export const PASSWORD_REFUSAL = 'Password fields are off limits: ask the user to type the password themselves.';
const sizeText = (n) => (!Number.isFinite(n) ? 'size unknown' : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
const text = (value) => [{ type: 'text', text: value }];

/**
 * `deps`: { sessions, access, cdp, chromeApi, sleep }. `sessions` is agents/sessions.js, `access` agents/access.js,
 * `cdp` agents/cdp.js. The result of a tool is the `content` array an MCP tool returns.
 */
export function createAgentTools({ sessions, access, cdp, halo, downloads, chromeApi = chrome, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
  const { tabs: tabsApi } = chromeApi;
  const scales = new Map(); // tabId -> screenshot pixels per CSS pixel
  tabsApi.onRemoved?.addListener((tabId) => scales.delete(tabId));

  // Over the debugger, never chrome.scripting: that needs a host permission for the site, which the extension does not hold.
  const inPage = (tab, func, ...args) => cdp.inPage(tab.id, func, ...args);

  // read_page and find number the iframes they list (f1, f2…, stable for the life of the tab): a ref inside one reads ref_f2_15.
  const frameTables = new Map(); // tabId -> { byId: Map(frameId -> n), byNum: Map(n -> frameId) }
  tabsApi.onRemoved?.addListener((tabId) => frameTables.delete(tabId));
  function numberOf(tabId, frameId) {
    let table = frameTables.get(tabId);
    if (!table) { table = { byId: new Map(), byNum: new Map() }; frameTables.set(tabId, table); }
    if (!table.byId.has(frameId)) { const n = table.byId.size + 1; table.byId.set(frameId, n); table.byNum.set(n, frameId); }
    return table.byId.get(frameId);
  }

  /**
   * The iframes of the page under the main frame, in document order (nested ones included), each with its number, the site it
   * is judged by and, when the person's rules refuse that site, the refusal (`refused`): the frame is then left unread.
   */
  async function pageFrames(agent, tab) {
    const { mainId, list } = await cdp.frames(tab.id);
    const children = new Map();
    for (const f of list) {
      if (f.id === mainId) continue;
      if (!children.has(f.parentId)) children.set(f.parentId, []);
      children.get(f.parentId).push(f);
    }
    const ordered = [];
    const walk = (id, depth) => { if (depth > 8) return; for (const f of children.get(id) ?? []) { ordered.push(f); walk(f.id, depth + 1); } };
    walk(mainId, 0);
    const frames = [];
    for (const f of ordered.slice(0, MAX_FRAMES)) {
      const origin = frameOriginOf(f);
      let refused = null;
      if (origin) { try { await access.check(agent, origin); } catch (e) { refused = String(e?.message ?? e); } }
      frames.push({ ...f, n: numberOf(tab.id, f.id), site: frameSiteOf(f), refused });
    }
    return { frames, omitted: Math.max(0, ordered.length - MAX_FRAMES) };
  }

  /** Runs a page script in every readable iframe at once; the refused ones and the failures come back as rows too. */
  async function inChildFrames(agent, tab, func, ...args) {
    const { frames, omitted } = await pageFrames(agent, tab);
    const rows = await Promise.all(frames.map(async (frame) => {
      if (frame.refused) return { frame, refused: frame.refused };
      try { return { frame, value: await cdp.inFrame(tab.id, frame, func, ...args) }; } catch (e) { return { frame, failed: String(e?.message ?? e).slice(0, 160) }; }
    }));
    return { rows, omitted };
  }
  // A refused site's frames (and the frames inside them) all give the same line: it is said once.
  const unique = (parts) => parts.filter((part, i) => parts.indexOf(part) === i);
  const frameHeader = (frame) => `[frame: ${frame.site}]`;
  /** The notes about the frames that could not be read: the agent must know that something of the page is missing. */
  const frameNote = (row) => (row.refused ? `${frameHeader(row.frame)} not readable: ${row.refused}` : row.failed ? `${frameHeader(row.frame)} could not be read: ${row.failed}` : null);
  const omittedNote = (omitted) => (omitted ? `… ${omitted} more frame${omitted > 1 ? 's' : ''} not read` : null);
  /** A line of a frame's outline, its refs made unambiguous: [ref_15] of frame f2 is [ref_f2_15]. */
  const inFrameRefs = (n, line) => line.replace(/\[ref_(\d+)\]/g, `[ref_f${n}_$1]`);

  /** Where a ref lives: the main frame, or the iframe its "f2" names, which the person's rules must allow as for any page. */
  async function refTarget(agent, tab, ref) {
    const parsed = parseRef(ref);
    if (parsed.frame === null) return { frame: null, ref: parsed.ref, byId: null };
    const frameId = frameTables.get(tab.id)?.byNum.get(parsed.frame);
    if (!frameId) throw new Error(`Frame f${parsed.frame} is unknown: read the page again with read_page or find.`);
    const byId = new Map((await cdp.frames(tab.id)).list.map((f) => [f.id, f]));
    const frame = byId.get(frameId);
    if (!frame) throw new Error(`Frame f${parsed.frame} is not on the page any more: read the page again with read_page or find.`);
    const origin = frameOriginOf(frame);
    if (origin) await access.check(agent, origin);
    return { frame, ref: parsed.ref, byId };
  }

  /** Whether the page, or one of its readable iframes, holds a password field. An iframe that cannot be asked counts as holding one. */
  async function pageHasPassword(agent, tab) {
    if (await inPage(tab, hasPasswordField)) return true;
    const { rows } = await inChildFrames(agent, tab, hasPasswordField);
    return rows.some((row) => row.value === true || row.failed || row.refused);
  }

  /** A password may sit in the page or in any of its iframes (a payment form): none of them is ever typed into. */
  async function passwordFocused(tab) {
    if (await inPage(tab, isPasswordFocused)) return true;
    const { mainId, list } = await cdp.frames(tab.id);
    const others = list.filter((f) => f.id !== mainId).slice(0, MAX_FRAMES);
    return (await Promise.all(others.map((f) => cdp.inFrame(tab.id, f, isPasswordFocused).catch(() => false)))).some(Boolean);
  }

  function waitForLoad(tabId, timeout = 30_000) {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); tabsApi.onUpdated.removeListener(listener); resolve(); };
      const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
      const timer = setTimeout(done, timeout);
      tabsApi.onUpdated.addListener(listener);
      tabsApi.get(tabId).then((t) => { if (t.status === 'complete' && t.url !== 'about:blank') done(); }).catch(done);
    });
  }

  const activate = async (tab) => { if (!tab.active) await tabsApi.update(tab.id, { active: true }); };

  /** A point of the page, in CSS pixels of its viewport; a ref inside an iframe is converted from the iframe's own viewport. */
  async function point(agent, tab, { coordinate, ref }) {
    if (ref) {
      const target = await refTarget(agent, tab, ref);
      const c = await cdp.inFrame(tab.id, target.frame, refCenter, target.ref);
      if (c?.error) throw new Error(c.error.replace(target.ref, ref));
      if (!target.frame) return c;
      const offset = await cdp.frameOffset(tab.id, target.frame, target.byId); // after refCenter: the scroll is done
      return { x: c.x + offset.x, y: c.y + offset.y };
    }
    if (!Array.isArray(coordinate) || coordinate.length !== 2) throw new Error('Provide coordinate [x, y] or ref.');
    const scale = scales.get(tab.id) || 1;
    return { x: coordinate[0] / scale, y: coordinate[1] / scale };
  }

  async function click(tab, at, button = 'left', count = 1) {
    await cdp.send(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    for (let i = 1; i <= count; i += 1) {
      await cdp.send(tab.id, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button, clickCount: i });
      await cdp.send(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button, clickCount: i });
    }
  }

  async function screenshot(tab) {
    await activate(tab);
    // The halo is part of the page: it must not be in what the agent sees.
    return halo ? halo.hidden(tab.id, () => capture(tab)) : capture(tab);
  }
  async function capture(tab) {
    const { cssVisualViewport: v } = await cdp.send(tab.id, 'Page.getLayoutMetrics');
    const { result } = await cdp.send(tab.id, 'Runtime.evaluate', { expression: 'devicePixelRatio', returnByValue: true });
    const factor = Math.min(1, SCREENSHOT_MAX_WIDTH / v.clientWidth);
    const { data } = await cdp.send(tab.id, 'Page.captureScreenshot', {
      format: 'jpeg', quality: 70,
      clip: { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale: factor / (result.value || 1) },
    });
    scales.set(tab.id, factor);
    const w = Math.round(v.clientWidth * factor);
    const h = Math.round(v.clientHeight * factor);
    return [{ type: 'image', data, mimeType: 'image/jpeg' }, { type: 'text', text: `Screenshot ${w}x${h} of ${tab.url}. computer coordinates use this image's pixels.` }];
  }

  /** The tab, once the person's rules allow the site it is on, and no dialog of the page blocks it. */
  async function allowedTab(agent, tabId, acts = false) {
    const tab = await sessions.resolve(agent, tabId);
    await access.check(agent, tab.url);
    await cdp.watch(tab.id);
    const blocked = cdp.dialogError(tab.id);
    if (blocked) throw blocked;
    // What starts a download in the next moments is the agent's, if it comes from this page (agents/downloads.js).
    if (acts) await downloads?.touch(agent, tab);
    await halo?.show(agent, tab.id);
    return tab;
  }

  /** Adds to a result that the action made a dialog of the page open: the agent must answer it before anything else. */
  function withDialogNote(tab, content) {
    const d = cdp.dialog(tab.id);
    if (!d) return content;
    return [...content, { type: 'text', text: `A ${d.type} dialog opened on this tab: "${String(d.message).replace(/\s+/g, ' ').slice(0, 300)}". Answer it with handle_dialog (accept or dismiss); the other tools refuse this tab until then.` }];
  }

  /** Mouse press, a dozen moves, release. A native HTML5 drag is picked up by Chrome (Input.setInterceptDrags) and dropped with drag events. */
  async function drag(tab, from, to) {
    const mouse = (type, at, extra = {}) => cdp.send(tab.id, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, ...extra });
    let data = null;
    let pressed = false;
    await cdp.send(tab.id, 'Input.setInterceptDrags', { enabled: true });
    const intercepted = cdp.waitForEvent(tab.id, 'Input.dragIntercepted', 60_000);
    intercepted.promise.then((p) => { data = p.data ?? { items: [], dragOperationsMask: 1 }; }, () => {});
    try {
      await mouse('mouseMoved', from);
      await mouse('mousePressed', from, { button: 'left', buttons: 1, clickCount: 1 });
      pressed = true;
      for (let i = 1; i <= DRAG_STEPS; i += 1) {
        const at = { x: from.x + ((to.x - from.x) * i) / DRAG_STEPS, y: from.y + ((to.y - from.y) * i) / DRAG_STEPS };
        await mouse('mouseMoved', at, { button: 'left', buttons: 1 });
        if (data) break; // Chrome took the drag over: the rest is told with drag events, not mouse moves
      }
      await sleep(100); // Chrome reports a native drag a moment after the mouse moved far enough
      if (data) for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send(tab.id, 'Input.dispatchDragEvent', { type, x: to.x, y: to.y, data });
      await mouse('mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 });
      pressed = false;
    } finally {
      intercepted.cancel();
      if (pressed) await mouse('mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 }).catch(() => {});
      await cdp.send(tab.id, 'Input.setInterceptDrags', { enabled: false }).catch(() => {});
    }
    return Boolean(data);
  }

  /** The ref of the element a CSS selector names: in the page first, then in its readable iframes (a ref of f2 reads ref_f2_15). */
  async function refOfSelector(agent, tab, selector) {
    if (typeof selector !== 'string' || !selector.trim()) throw new Error('selector must be a CSS selector.');
    const here = await inPage(tab, refForSelector, selector);
    if (here?.error) throw new Error(here.error);
    if (here?.ref) return here.ref;
    const { rows } = await inChildFrames(agent, tab, refForSelector, selector);
    for (const row of rows) if (row.value?.ref) return `ref_f${row.frame.n}_${row.value.ref.slice('ref_'.length)}`;
    throw new Error(`No element matches ${selector}: read the page again with read_page or find, or give a ref.`);
  }

  /** The ref of the element at a point of the last screenshot (as for computer): the frame under the point is asked, not the page. */
  async function refOfPoint(agent, tab, coordinate) {
    if (!Array.isArray(coordinate) || coordinate.length !== 2 || !coordinate.every(Number.isFinite)) throw new Error('coordinate must be [x, y].');
    const at = await point(agent, tab, { coordinate });
    let frame = null;
    let local = at;
    try {
      const hit = await cdp.send(tab.id, 'DOM.getNodeForLocation', { x: Math.round(at.x), y: Math.round(at.y), includeUserAgentShadowDOM: false });
      const { mainId, list } = await cdp.frames(tab.id);
      if (hit?.frameId && hit.frameId !== mainId) {
        const byId = new Map(list.map((f) => [f.id, f]));
        frame = byId.get(hit.frameId) ?? null;
        if (frame) {
          const origin = frameOriginOf(frame);
          if (origin) await access.check(agent, origin);
          const offset = await cdp.frameOffset(tab.id, frame, byId);
          local = { x: at.x - offset.x, y: at.y - offset.y };
        }
      }
    } catch (e) {
      if (e instanceof AccessError) throw e;
      frame = null; // no hit test: the page itself is asked
      local = at;
    }
    const found = await cdp.inFrame(tab.id, frame, refAtPoint, local.x, local.y);
    if (!found?.ref) throw new Error(`Nothing at ${coordinate[0]},${coordinate[1]}: take a screenshot again with computer and give a point inside the page.`);
    return frame ? `ref_f${numberOf(tab.id, frame.id)}_${found.ref.slice('ref_'.length)}` : found.ref;
  }

  /** Drops files (paths the daemon validated) on an element, as if they came from the file manager. */
  async function dropFiles(agent, tab, ref, paths) {
    await activate(tab);
    const at = await point(agent, tab, { ref });
    await halo?.move(tab.id, at);
    const data = { items: [], files: paths, dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send(tab.id, 'Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
  }

  async function computerAction(agent, tab, args) {
    switch (args.action) {
      case 'screenshot': return screenshot(tab);
      case 'wait': await sleep(Math.min(Number(args.duration) || 1, 10) * 1000); return text('Waited');
      case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
        await activate(tab);
        const at = await point(agent, tab, args);
        await halo?.move(tab.id, at);
        const count = { double_click: 2, triple_click: 3 }[args.action] || 1;
        await click(tab, at, args.action === 'right_click' ? 'right' : 'left', count);
        await sleep(300);
        return text(`${args.action} at ${Math.round(at.x)},${Math.round(at.y)} (CSS px)`);
      }
      case 'left_click_drag': {
        await activate(tab);
        const from = await point(agent, tab, { coordinate: args.start_coordinate, ref: args.start_ref });
        const to = await point(agent, tab, { coordinate: args.coordinate, ref: args.ref });
        await halo?.move(tab.id, from);
        const native = await drag(tab, from, to); // no halo after it: the page may be blocked by a dialog now
        await sleep(300);
        return text(`left_click_drag from ${Math.round(from.x)},${Math.round(from.y)} to ${Math.round(to.x)},${Math.round(to.y)} (CSS px)${native ? ': the page started a native drag, which was dropped at the end point' : ''}`);
      }
      case 'hover': {
        const at = await point(agent, tab, args);
        await halo?.move(tab.id, at);
        await cdp.send(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
        return text('Hovered');
      }
      case 'type': {
        if (typeof args.text !== 'string') throw new Error('Missing text');
        if (await passwordFocused(tab)) throw new Error(PASSWORD_REFUSAL);
        await cdp.send(tab.id, 'Input.insertText', { text: args.text });
        return text('Typed');
      }
      case 'key': {
        const keys = parseKeys(args.text);
        // A key that inserts a character is typing: the password rule holds for it too. Enter submits, it does not type.
        if (keys.some((k) => k.text && k.text !== '\r') && await passwordFocused(tab)) throw new Error(PASSWORD_REFUSAL);
        for (const k of keys) {
          const { text: chars, commands, ...base } = k;
          await cdp.send(tab.id, 'Input.dispatchKeyEvent', { type: chars ? 'keyDown' : 'rawKeyDown', ...base, text: chars, commands });
          await cdp.send(tab.id, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        }
        await sleep(200);
        return text(`Pressed ${args.text}`);
      }
      case 'scroll': {
        const { cssVisualViewport: v } = await cdp.send(tab.id, 'Page.getLayoutMetrics');
        const at = args.coordinate || args.ref ? await point(agent, tab, args) : { x: v.clientWidth / 2, y: v.clientHeight / 2 };
        const amount = Math.min(Number(args.scroll_amount) || 3, 20) * 100;
        const [dx, dy] = { up: [0, -amount], down: [0, amount], left: [-amount, 0], right: [amount, 0] }[args.scroll_direction || 'down'] || [0, amount];
        await cdp.send(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: dy });
        await sleep(300);
        return text(`Scrolled ${args.scroll_direction || 'down'}`);
      }
      case 'scroll_to': {
        if (!args.ref) throw new Error('Missing ref');
        await point(agent, tab, { ref: args.ref });
        return text(`Scrolled to ${args.ref}`);
      }
      default: throw new Error(`Unknown action: ${args.action}`);
    }
  }

  /** The downloads of the agent's own tabs since its session began: never the person's, never another agent's (agents/downloads.js). */
  async function listDownloads(agent, { tabId } = {}) {
    const only = tabId === undefined ? undefined : (await sessions.resolve(agent, tabId)).id;
    const rows = await downloads.list(agent, only === undefined ? {} : { tabId: only });
    if (!rows.length) return text(`No download has started from ${only === undefined ? 'your tabs' : `tab ${only}`} in this session. Only what a page of yours started within 30 s of your last action, or what downloads fetched, is listed; the person's own downloads never are.`);
    return text(`${rows.length} download${rows.length > 1 ? 's' : ''} from ${only === undefined ? 'your tabs' : `tab ${only}`} in this session:\n${rows.map(describeDownload).join('\n')}`);
  }

  /**
   * Downloads an address, or the link a ref stands for, with the person's browser (its cookies: a file behind a login comes), and
   * waits for it to end. Only http(s): a blob: or data: address belongs to the page that made it. The site must be one the agent may
   * visit, and so must the one a redirect leads to (the download is then stopped and removed).
   */
  async function downloadFile(agent, { tabId, url, ref, timeout_s: timeoutS }) {
    if (!url && !ref) throw new Error('Give the url to download, or the ref of a link (from read_page or find).');
    if (url && ref) throw new Error('Give url or ref, not both.');
    const tab = await allowedTab(agent, tabId, true);
    let address = url;
    if (ref) {
      const target = await refTarget(agent, tab, ref);
      const found = await cdp.inFrame(tab.id, target.frame, refLink, target.ref);
      if (found?.error) throw new Error(found.error.replace(target.ref, ref));
      address = found.href;
    }
    let wanted;
    try { wanted = new URL(address, tab.url); } catch { throw new Error(`Invalid address: ${String(address).slice(0, 200)}`); }
    if (wanted.protocol === 'blob:' || wanted.protocol === 'data:') throw new Error(`${wanted.protocol} addresses are refused: they only exist inside the page that made them. Click the link or button with computer instead, then read downloads.`);
    if (wanted.protocol !== 'https:' && wanted.protocol !== 'http:') throw new Error(`Only http(s) addresses can be downloaded, not ${wanted.protocol}`);
    await access.check(agent, wanted.href);
    const seconds = timeoutS === undefined ? DOWNLOAD_DEFAULT_S : Math.min(Math.max(Number(timeoutS) || 0, 0), DOWNLOAD_MAX_S);
    const started = now();
    // Chrome answers only once the download has begun, which a server that is slow to reply holds back: that wait is bounded too. The
    // download is recorded as the agent's whenever it does begin, so downloads finds it later.
    const begun = downloads.start(agent, tab.id, wanted.href);
    begun.catch(() => {});
    let timer;
    const id = await Promise.race([begun, new Promise((resolve) => { timer = setTimeout(() => resolve(null), seconds * 1000); })]);
    clearTimeout(timer);
    if (id === null) return text(`Not started after ${seconds} s: Chrome has not begun the download (the server is slow to answer). It goes on in Chrome; read downloads later for its final path.`);
    const checked = new Set([wanted.href]);
    for (;;) {
      const d = await downloads.current(agent, id);
      if (!d || d.gone) throw new Error('The download disappeared before it ended: it was removed from Chrome.');
      // A redirect may lead to a site the person did not allow: that file is not wanted, and not kept.
      if (d.finalUrl && !checked.has(d.finalUrl)) {
        checked.add(d.finalUrl);
        try { await access.check(agent, d.finalUrl); } catch (e) { await downloads.discard(id); throw e; }
      }
      if (d.state === 'complete') return text(`Downloaded: ${describeDownload(d).slice(2)}`);
      if (d.state === 'interrupted') throw new Error(`The download failed: ${describeDownload(d).slice(2)}`);
      const waitingForPerson = d.danger && !['safe', 'accepted', 'allowlistedByPolicy', 'deepScannedSafe'].includes(d.danger);
      const elapsed = (now() - started) / 1000;
      if (waitingForPerson || elapsed >= seconds) return text(`${waitingForPerson ? 'Not finished' : `Still downloading after ${elapsed.toFixed(1)} s`}: ${describeDownload(d).slice(2)}. It goes on in Chrome; read downloads later for its final path.`);
      await sleep(DOWNLOAD_POLL_MS);
    }
  }

  /**
   * One recorded request. What the page SENT in its body is shown only when it cannot be a credential (no password field on the
   * page or in its frames, not a sign-in address); the answer's body only on request, and the extension's JavaScript switch is
   * checked by the caller (index.js), as for javascript_exec.
   */
  async function networkDetail(agent, { tabId, id, body = false } = {}) {
    if (!/^r\d+$/i.test(String(id ?? ''))) throw new Error('Give the id of a request listed by network_requests (like r12).');
    const tab = await allowedTab(agent, tabId);
    const entry = cdp.debug.requestById(tab.id, id);
    if (!entry) throw new Error(`Request ${id} is not in the list of this tab (the last ${NETWORK_KEPT} are kept, and only from the first network_requests call). Call network_requests again.`);
    let bodyHidden = null;
    if (entry.postData !== null || body) {
      if (entry.signIn) bodyHidden = 'a sign-in address';
      else if (await pageHasPassword(agent, tab)) bodyHidden = 'the page has a password field';
    }
    const parts = [describeRequestDetail(entry, { bodyHidden })];
    if (body) {
      if (bodyHidden) parts.push(`response body: ${HIDDEN_BODY} (${bodyHidden})`);
      else if (!entry.done) parts.push('response body: the request has not finished yet: ask again in a moment.');
      else if (entry.error) parts.push('response body: none (the request failed).');
      else {
        try {
          const r = await cdp.responseBody(tab.id, entry);
          parts.push(`response body:\n${describeBody(r.body ?? '', r.base64Encoded)}`);
        } catch (e) { parts.push(`response body: not available (${String(e?.message ?? e).slice(0, 160)}). Chrome keeps it only for a while, and not for a redirect.`); }
      }
    }
    return text(parts.join('\n'));
  }

  return {
    async tabs_context(agent) {
      const { entry, tabs } = await sessions.live(agent);
      if (!tabs.length) return text(`No open tab for ${agent}. Use tabs_create.`);
      return text(tabs.map((t) => `${t.id === entry.current ? '*' : ' '} tabId=${t.id} ${t.title || '(untitled)'} — ${t.url}`).join('\n'));
    },

    async tabs_create(agent, { url }, ctx = {}) {
      const target = url || 'about:blank';
      await access.check(agent, target);
      const tab = await sessions.create(agent, target, { panelWindowId: ctx.panelWindowId });
      if (url) await waitForLoad(tab.id);
      const fresh = await tabsApi.get(tab.id);
      if (url) await halo?.show(agent, tab.id);
      return text(`Created tab: tabId=${tab.id} ${fresh.title || ''} — ${fresh.url || target}`);
    },

    async tabs_close(agent, { tabId }) {
      const tab = await sessions.resolve(agent, tabId);
      await tabsApi.remove(tab.id);
      return text(`Closed tab ${tab.id}`);
    },

    async navigate(agent, { tabId, url }, ctx = {}) {
      // No tab yet (and none named): the agent's first page opens its window, as in Timon in Chrome.
      if (tabId === undefined && url && url !== 'back' && url !== 'forward' && !(await sessions.live(agent)).tabs.length) {
        await access.check(agent, url);
        const created = await sessions.create(agent, url, { panelWindowId: ctx.panelWindowId });
        await waitForLoad(created.id);
        const fresh = await tabsApi.get(created.id);
        await access.check(agent, fresh.url); // a redirect must be allowed too
        await halo?.show(agent, created.id);
        return text(`Loaded: ${fresh.title || ''} — ${fresh.url}`);
      }
      const tab = await sessions.resolve(agent, tabId);
      await cdp.watch(tab.id);
      const blocked = cdp.dialogError(tab.id);
      if (blocked) throw blocked;
      await downloads?.touch(agent, tab); // an address that answers with a file starts a download in this tab
      // A page asking "Leave site?" (beforeunload) stops the navigation until it is answered.
      const opening = cdp.waitForEvent(tab.id, 'Page.javascriptDialogOpening', 40_000);
      opening.promise.catch(() => {});
      try {
        if (url === 'back' || url === 'forward') {
          await access.check(agent, tab.url);
          await (url === 'back' ? tabsApi.goBack(tab.id) : tabsApi.goForward(tab.id));
        } else {
          if (!url) throw new Error('Missing url');
          await access.check(agent, url);
          await tabsApi.update(tab.id, { url });
        }
        await sleep(200);
        await Promise.race([waitForLoad(tab.id), opening.promise.then(() => {}, () => new Promise(() => {}))]);
      } finally { opening.cancel(); }
      if (cdp.dialog(tab.id)) return withDialogNote(tab, text(`Navigation to ${url} is waiting for the page.`));
      const fresh = await tabsApi.get(tab.id);
      await access.check(agent, fresh.url); // a redirect must be allowed too
      await halo?.show(agent, tab.id);
      return text(`Loaded: ${fresh.title || ''} — ${fresh.url}`);
    },

    async get_page_text(agent, { tabId, max_chars = 30000, max_items }) {
      const tab = await allowedTab(agent, tabId);
      const limit = Math.min(max_chars, 100000);
      const items = Number.isInteger(max_items) && max_items > 0 ? Math.min(max_items, MAX_ITEMS) : null;
      let r = await inPage(tab, pageText, limit, items);
      // A feed draws its posts after the page has loaded (a timeline fetches them): while the page says it is still empty, read again.
      const started = now();
      while (r.pending && now() - started < FEED_WAIT_MS) { await sleep(FEED_POLL_MS); r = await inPage(tab, pageText, limit, items); }
      const notes = [
        r.omitted ? `… ${r.omitted} more post${r.omitted > 1 ? 's' : ''} not shown (max_items is ${items}): ask for more, or scroll for the ones the page has not drawn.` : null,
        r.pending ? `… this page still looked empty or unfinished after ${FEED_WAIT_MS / 1000} s (a feed that has not drawn its posts?): read it again, or wait_for what you expect.` : null,
      ].filter(Boolean);
      const parts = [`${r.title} — ${r.url}\n\n${r.text}${r.total > r.text.length ? `\n… [truncated: ${r.total} characters in total]` : ''}${notes.map((n) => `\n${n}`).join('')}`];
      const { rows, omitted } = await inChildFrames(agent, tab, pageText, limit, items);
      for (const row of rows) {
        const note = frameNote(row);
        if (note) parts.push(note);
        else if (row.value?.text) parts.push(`${frameHeader(row.frame)}\n${row.value.text}${row.value.total > row.value.text.length ? `\n… [truncated: ${row.value.total} characters in total]` : ''}`);
      }
      if (omittedNote(omitted)) parts.push(omittedNote(omitted));
      return text(unique(parts).join('\n\n'));
    },

    async read_page(agent, { tabId, filter = 'interactive', max_chars = 40000 }) {
      const tab = await allowedTab(agent, tabId);
      const mode = filter === 'all' ? 'all' : 'interactive';
      const limit = Math.min(max_chars, 100000);
      const r = await inPage(tab, snapshot, mode, limit, '');
      const parts = [`${r.title} — ${r.url}\nviewport ${r.viewport}, scroll ${r.scroll}\n\n${r.lines.join('\n') || '(no elements)'}${r.truncated ? '\n… [truncated]' : ''}`];
      const { rows, omitted } = await inChildFrames(agent, tab, snapshot, mode, limit, '');
      for (const row of rows) {
        const note = frameNote(row);
        if (note) parts.push(note);
        else if (row.value?.lines?.length) parts.push(`${frameHeader(row.frame)}\n${row.value.lines.map((l) => inFrameRefs(row.frame.n, l)).join('\n')}${row.value.truncated ? '\n… [truncated]' : ''}`);
      }
      if (omittedNote(omitted)) parts.push(omittedNote(omitted));
      return text(truncate(unique(parts).join('\n\n'), limit * 2));
    },

    async find(agent, { tabId, query }) {
      if (!query) throw new Error('Missing query');
      const tab = await allowedTab(agent, tabId);
      const q = query.toLowerCase();
      const r = await inPage(tab, snapshot, 'all', 100000, q);
      const lines = r.lines.map((l) => l.trim()).slice(0, 20);
      const parts = lines.length ? [lines.join('\n')] : [];
      let room = 20 - lines.length;
      const notes = [];
      const { rows, omitted } = await inChildFrames(agent, tab, snapshot, 'all', 100000, q);
      for (const row of rows) {
        const note = frameNote(row);
        if (note) { notes.push(note); continue; }
        const hits = (row.value?.lines ?? []).map((l) => inFrameRefs(row.frame.n, l.trim())).slice(0, room);
        if (!hits.length) continue;
        room -= hits.length;
        parts.push(`${frameHeader(row.frame)}\n${hits.join('\n')}`);
      }
      if (omittedNote(omitted)) notes.push(omittedNote(omitted));
      return text(unique([...(parts.length ? parts : [`No element matches "${query}".`]), ...notes]).join('\n\n'));
    },

    async computer(agent, args) {
      const tab = await allowedTab(agent, args.tabId, args.action !== 'screenshot');
      return withDialogNote(tab, await computerAction(agent, tab, args));
    },

    async handle_dialog(agent, { tabId, action, prompt_text: promptText }) {
      if (action !== 'accept' && action !== 'dismiss') throw new Error('action must be "accept" or "dismiss".');
      const tab = await sessions.resolve(agent, tabId);
      await access.check(agent, tab.url);
      await cdp.watch(tab.id);
      const d = cdp.dialog(tab.id);
      if (!d) throw new Error('No dialog is open on this tab.');
      await downloads?.touch(agent, tab); // "Download this file?" is answered here
      if (promptText !== undefined) {
        if (action !== 'accept') throw new Error('prompt_text only goes with action "accept".');
        if (d.type !== 'prompt') throw new Error(`prompt_text only applies to a prompt dialog: this one is a ${d.type} dialog.`);
        if (PASSWORD_PROMPT.test(d.message)) throw new Error(PASSWORD_REFUSAL);
        // The page's thread is blocked by the dialog and may not answer: then only the question above protects.
        let timer;
        const focused = await Promise.race([passwordFocused(tab).catch(() => false), new Promise((r) => { timer = setTimeout(() => r(false), 1500); })]);
        clearTimeout(timer);
        if (focused) throw new Error(PASSWORD_REFUSAL);
      }
      // A dialog a frame of another site opened is answered in that frame's session: the page's own does not know it.
      await cdp.send(tab.id, 'Page.handleJavaScriptDialog', { accept: action === 'accept', ...(promptText !== undefined ? { promptText } : {}) }, d.sessionId ?? null);
      cdp.closeDialog(tab.id);
      await sleep(200);
      const next = cdp.dialog(tab.id); // a page may open another one at once
      const done = `${action === 'accept' ? 'Accepted' : 'Dismissed'} the ${d.type} dialog: "${String(d.message).replace(/\s+/g, ' ').slice(0, 300)}".`;
      return next ? withDialogNote(tab, text(done)) : text(done);
    },

    async form_input(agent, { tabId, ref, value }) {
      const tab = await allowedTab(agent, tabId, true);
      const target = await refTarget(agent, tab, ref);
      const r = await cdp.inFrame(tab.id, target.frame, setValue, target.ref, value);
      if (r?.error) throw new Error(r.error.replace(target.ref, ref));
      return text(r.ok);
    },

    async upload_file(agent, { tabId, ref: given, selector, coordinate, paths, sizes = [], method = 'auto' }) {
      if (!Array.isArray(paths) || !paths.length) throw new Error('Missing paths');
      if (method !== 'auto' && method !== 'drop') throw new Error('method must be "auto" or "drop".');
      if ([given, selector, coordinate].filter((v) => v !== undefined && v !== null).length > 1) throw new Error('Give only one of ref, selector and coordinate.');
      const tab = await allowedTab(agent, tabId, true);
      // A drop zone with no role has no ref: it is found by a selector or a point, and from there it is a ref like any other.
      const ref = selector !== undefined && selector !== null ? await refOfSelector(agent, tab, selector)
        : coordinate ? await refOfPoint(agent, tab, coordinate) : given;
      const list = paths.map((p, i) => `${p.split(/[\\/]/).pop()} (${sizeText(sizes[i])})`).join(', ');
      const plural = `${paths.length} file${paths.length > 1 ? 's' : ''}`;
      const dropped = async (why) => {
        await dropFiles(agent, tab, ref, paths);
        await sleep(300);
        return withDialogNote(tab, text(`${why}Dropped ${plural} on ${ref}: ${list}. The page received the drop events; check the page to see that it took them.`));
      };
      if (method === 'drop') {
        if (!ref) throw new Error('method "drop" needs the ref of the element to drop the files on.');
        return dropped('');
      }
      // The element may be in an iframe: its commands then go to the session that frame lives in (a node id means nothing to another).
      const target = ref ? await refTarget(agent, tab, ref) : { frame: null, ref: null };
      const frameSession = target.frame?.sessionId ?? null;
      const info = await cdp.inFrame(tab.id, target.frame, inspectFileTarget, target.ref);
      if (info?.error) throw new Error(info.error.replace(target.ref ?? '', ref ?? ''));
      const needMultiple = `${paths.length} files given, but this field takes one file: give one path, or the ref of a field that accepts several.`;
      const noPicker = `No file picker opened within 10 s of clicking ${ref}: it is not a file button, or the page needs another step first.`;
      let backendNodeId;
      let nodeSession = frameSession;
      if (info.kind === 'input') {
        // Straight into the input: no click, no system window.
        if (paths.length > 1 && !info.multiple) throw new Error(needMultiple);
        backendNodeId = await cdp.nodeIn(tab.id, target.frame, fileTargetElement, target.ref);
        if (!backendNodeId) throw new Error(`Reference ${ref} not found: read the page again with read_page or find.`);
      } else {
        // A button or a drop zone: Chrome is told to hand the picker to us instead of opening the system window.
        await cdp.send(tab.id, 'Page.enable', {}, frameSession);
        await cdp.send(tab.id, 'Page.setInterceptFileChooserDialog', { enabled: true }, frameSession);
        try {
          const opened = cdp.waitForEvent(tab.id, 'Page.fileChooserOpened', FILE_CHOOSER_WAIT_MS, noPicker);
          try {
            await activate(tab);
            const at = await point(agent, tab, { ref });
            await halo?.move(tab.id, at);
            await click(tab, at);
          } catch (e) { opened.cancel(); throw e; }
          const chooser = await opened.promise;
          if (paths.length > 1 && chooser.mode !== 'selectMultiple') throw new Error(needMultiple);
          backendNodeId = chooser.backendNodeId;
          nodeSession = chooser.sessionId ?? null;
          if (!backendNodeId) throw new Error('Chrome opened a file picker but did not say which input it belongs to: give the ref of the file input itself.');
        } catch (e) {
          // A drop zone opens no picker: the files are dropped on it, as from the file manager.
          if (e?.message !== noPicker) throw e;
          await cdp.send(tab.id, 'Page.setInterceptFileChooserDialog', { enabled: false }, frameSession).catch(() => {});
          return dropped('No file picker opened, so the files were dropped on the element instead. ');
        } finally {
          await cdp.send(tab.id, 'Page.setInterceptFileChooserDialog', { enabled: false }, frameSession).catch(() => {});
        }
      }
      await cdp.send(tab.id, 'DOM.setFileInputFiles', { files: paths, backendNodeId }, nodeSession);
      return text(`Attached ${plural} to ${ref ?? 'the file input of the page'}: ${list}. The page now holds them; it may still need a click to upload or send.`);
    },

    /**
     * Waits for text, a CSS selector or a ref to be visible (or, with state "hidden", gone), checking every quarter of a second
     * in the page and its iframes: the agent does not loop on pauses itself. A dialog of the page ends the wait (it blocks the
     * page); a timeout is an answer, not an error.
     */
    async wait_for(agent, { tabId, text: wanted, selector, ref, state = 'visible', timeout_s: timeoutS }) {
      if (!wanted && !selector && !ref) throw new Error('Give what to wait for: text, selector or ref.');
      if (state !== 'visible' && state !== 'hidden') throw new Error('state must be "visible" or "hidden".');
      const seconds = timeoutS === undefined ? WAIT_DEFAULT_S : Math.min(Math.max(Number(timeoutS) || 0, 0), WAIT_MAX_S);
      const tab = await allowedTab(agent, tabId, true); // a dialog already open fails the wait at once; what the agent clicked may still be exporting
      const want = state === 'visible';
      const started = now();
      const elapsed = () => `${((now() - started) / 1000).toFixed(1)} s`;
      const what = [wanted && `the text "${wanted}"`, selector && `the selector ${selector}`, ref && `${ref}`].filter(Boolean).join(' and ');
      // Whether the conditions hold now: every one given is visible somewhere in the page (want visible), or none is (want hidden).
      async function holds() {
        const seen = {};
        const take = (answer) => { if (answer?.error) throw new Error(answer.error); for (const k of ['text', 'selector', 'ref']) if (answer?.[k]) seen[k] = true; };
        const given = [wanted && 'text', selector && 'selector', ref && 'ref'].filter(Boolean);
        const decided = () => (want ? given.every((k) => seen[k]) : given.some((k) => seen[k]));
        if (ref) {
          const target = await refTarget(agent, tab, ref);
          const answer = await cdp.inFrame(tab.id, target.frame, waitProbe, { ref: target.ref });
          if (want && !answer.refKnown) throw new Error(`Reference ${ref} not found: read the page again with read_page or find.`);
          take({ ref: answer.ref });
        }
        if (wanted || selector) {
          const spec = { ...(wanted ? { text: wanted } : {}), ...(selector ? { selector } : {}) };
          take(await inPage(tab, waitProbe, spec));
          // The text or the element may be in an iframe: only looked for there when the page itself did not settle the question.
          if (!decided()) for (const row of (await inChildFrames(agent, tab, waitProbe, spec)).rows) take(row.value);
        }
        return want ? decided() : !decided();
      }
      const opening = cdp.waitForEvent(tab.id, 'Page.javascriptDialogOpening', seconds * 1000 + 10_000);
      opening.promise.catch(() => {});
      const dialog = opening.promise.then(() => 'dialog', () => new Promise(() => {}));
      let lastError = null;
      try {
        for (;;) {
          await downloads?.touch(agent, tab); // still waiting on what the agent started: its download may come at the end of it
          const check = holds().then((v) => { lastError = null; return v; }, (e) => { if (e instanceof AccessError || /^(Invalid CSS|Reference|Frame f)/.test(e?.message)) throw e; lastError = e; return false; });
          check.catch(() => {});
          const outcome = await Promise.race([check, dialog]); // a dialog blocks the page's thread: the check would never answer
          if (outcome === 'dialog') throw cdp.dialogError(tab.id) ?? new Error('A dialog of the page opened while waiting: answer it with handle_dialog.');
          if (outcome) return text(`${want ? 'Found' : 'Gone'}: ${what} ${want ? 'is visible' : 'is no longer visible'} after ${elapsed()}.`);
          if ((now() - started) / 1000 >= seconds) return text(`Timed out after ${elapsed()}: ${what} ${want ? 'is still not visible' : 'is still visible'}.${lastError ? ` The last check failed: ${String(lastError.message).slice(0, 200)}` : ''}`);
          await sleep(WAIT_POLL_MS);
        }
      } finally { opening.cancel(); }
    },

    /** With a url or a ref, downloads it and waits for it to end; with neither, lists the agent's downloads. */
    async downloads(agent, args = {}) {
      return args.url || args.ref ? downloadFile(agent, args) : listDownloads(agent, args);
    },

    /** What the page logged (console.*, uncaught exceptions, CSP and CORS reports, failed loads), oldest first. Recorded since the tab was first used. */
    async console_messages(agent, { tabId, level = 'all', clear = false } = {}) {
      if (!['all', 'warning', 'error'].includes(level)) throw new Error('level must be "error", "warning" or "all".');
      const tab = await allowedTab(agent, tabId);
      const { entries, total, held } = cdp.debug.consoleEntries(tab.id, { level, max: CONSOLE_SHOWN });
      if (clear) await cdp.clearConsole(tab.id);
      const head = `${tab.url}`;
      if (!entries.length) {
        return text(`${head}\nNo ${level === 'all' ? '' : `${level} `}console message${held && level !== 'all' ? ` (${held} of other levels)` : ''} since this tab was first used by you${clear ? '; the list is cleared' : ''}. Messages from before that are not kept: reload the page to see its start.`);
      }
      const omitted = total - entries.length;
      return text(`${head}\n${entries.length} console message${entries.length > 1 ? 's' : ''}${omitted ? ` (the ${omitted} older ones are not shown: narrow with level)` : ''}, oldest first${clear ? '; the list is cleared' : ''}:\n${entries.map(describeConsole).join('\n')}`);
    },

    /**
     * With an id, one request in detail; without, the requests of the tab, newest first. The recording starts here, on the first use:
     * Chrome reports every request once it is on.
     */
    async network_requests(agent, { tabId, id, body, filter, type, failed_only: failedOnly = false } = {}) {
      if (id !== undefined) return networkDetail(agent, { tabId, id, body });
      const tab = await allowedTab(agent, tabId);
      const started = await cdp.startNetwork(tab.id);
      const { entries, total, held } = cdp.debug.requestList(tab.id, { filter, type, failedOnly, max: NETWORK_SHOWN });
      const notes = [];
      if (started) notes.push('Recording of this tab\'s requests starts now: the ones made before this call are not in the list. Reload the page (navigate to its address) or repeat the action, then call again.');
      if (!entries.length) return text(`${tab.url}\n${held ? `None of the ${held} recorded request${held > 1 ? 's' : ''} matches.` : 'No request recorded yet.'}${notes.map((n) => `\n${n}`).join('')}`);
      const omitted = total - entries.length;
      return text(`${tab.url}\n${entries.length} request${entries.length > 1 ? 's' : ''}, newest first${omitted ? ` (${omitted} more not shown: narrow with filter, type or failed_only)` : ''}; ${held} kept (the last ${NETWORK_KEPT}). Address and headers have their secrets hidden. network_requests { id } gives one in detail.\n${entries.map(describeRequest).join('\n')}${notes.map((n) => `\n${n}`).join('')}`);
    },

    async javascript_exec(agent, { tabId, code }) {
      if (!code) throw new Error('Missing code');
      const tab = await allowedTab(agent, tabId, true);
      const r = await cdp.evaluate(tab.id, code);
      if (r.exceptionDetails) throw new Error(`Exception: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      const value = r.result.value === undefined ? String(r.result.description ?? r.result.type) : JSON.stringify(r.result.value, null, 1);
      return text(truncate(value ?? 'undefined', 20000));
    },
  };
}
