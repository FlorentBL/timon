// The ten tools an agent calls in its own Chrome window (list_profiles and switch_profile are the daemon's).
// Same names and results as "Timon in Chrome" (MIT, Florent BL), which this extension absorbs.
// Every tool checks the site first; nothing here ever types in a password field.
import { parseKeys, truncate } from './lib.js';
import { pageText, snapshot, refCenter, setValue, isPasswordFocused, inspectFileTarget, fileTargetElement } from './page-scripts.js';

const SCREENSHOT_MAX_WIDTH = 1280;
const FILE_CHOOSER_WAIT_MS = 10_000;
export const PASSWORD_REFUSAL = 'Password fields are off limits: ask the user to type the password themselves.';
const sizeText = (n) => (!Number.isFinite(n) ? 'size unknown' : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
const text = (value) => [{ type: 'text', text: value }];

/**
 * `deps`: { sessions, access, cdp, chromeApi, sleep }. `sessions` is agents/sessions.js, `access` agents/access.js,
 * `cdp` agents/cdp.js. The result of a tool is the `content` array an MCP tool returns.
 */
export function createAgentTools({ sessions, access, cdp, halo, chromeApi = chrome, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const { tabs: tabsApi } = chromeApi;
  const scales = new Map(); // tabId -> screenshot pixels per CSS pixel
  tabsApi.onRemoved?.addListener((tabId) => scales.delete(tabId));

  // Over the debugger, never chrome.scripting: that needs a host permission for the site, which the extension does not hold.
  const inPage = (tab, func, ...args) => cdp.inPage(tab.id, func, ...args);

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

  async function point(tab, { coordinate, ref }) {
    if (ref) {
      const c = await inPage(tab, refCenter, ref);
      if (c?.error) throw new Error(c.error);
      return c;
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

  /** The tab, once the person's rules allow the site it is on. */
  async function allowedTab(agent, tabId) {
    const tab = await sessions.resolve(agent, tabId);
    await access.check(agent, tab.url);
    await halo?.show(agent, tab.id);
    return tab;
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
      if (url === 'back' || url === 'forward') {
        await access.check(agent, tab.url);
        await (url === 'back' ? tabsApi.goBack(tab.id) : tabsApi.goForward(tab.id));
      } else {
        if (!url) throw new Error('Missing url');
        await access.check(agent, url);
        await tabsApi.update(tab.id, { url });
      }
      await sleep(200);
      await waitForLoad(tab.id);
      const fresh = await tabsApi.get(tab.id);
      await access.check(agent, fresh.url); // a redirect must be allowed too
      await halo?.show(agent, tab.id);
      return text(`Loaded: ${fresh.title || ''} — ${fresh.url}`);
    },

    async get_page_text(agent, { tabId, max_chars = 30000 }) {
      const tab = await allowedTab(agent, tabId);
      const r = await inPage(tab, pageText, Math.min(max_chars, 100000));
      return text(`${r.title} — ${r.url}\n\n${r.text}${r.total > r.text.length ? `\n… [truncated: ${r.total} characters in total]` : ''}`);
    },

    async read_page(agent, { tabId, filter = 'interactive', max_chars = 40000 }) {
      const tab = await allowedTab(agent, tabId);
      const r = await inPage(tab, snapshot, filter === 'all' ? 'all' : 'interactive', Math.min(max_chars, 100000), '');
      return text(`${r.title} — ${r.url}\nviewport ${r.viewport}, scroll ${r.scroll}\n\n${r.lines.join('\n') || '(no elements)'}${r.truncated ? '\n… [truncated]' : ''}`);
    },

    async find(agent, { tabId, query }) {
      if (!query) throw new Error('Missing query');
      const tab = await allowedTab(agent, tabId);
      const r = await inPage(tab, snapshot, 'all', 100000, query.toLowerCase());
      const lines = r.lines.map((l) => l.trim()).slice(0, 20);
      return text(lines.length ? lines.join('\n') : `No element matches "${query}".`);
    },

    async computer(agent, args) {
      const tab = await allowedTab(agent, args.tabId);
      switch (args.action) {
        case 'screenshot': return screenshot(tab);
        case 'wait': await sleep(Math.min(Number(args.duration) || 1, 10) * 1000); return text('Waited');
        case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
          await activate(tab);
          const at = await point(tab, args);
          await halo?.move(tab.id, at);
          const count = { double_click: 2, triple_click: 3 }[args.action] || 1;
          await click(tab, at, args.action === 'right_click' ? 'right' : 'left', count);
          await sleep(300);
          return text(`${args.action} at ${Math.round(at.x)},${Math.round(at.y)} (CSS px)`);
        }
        case 'hover': {
          const at = await point(tab, args);
          await halo?.move(tab.id, at);
          await cdp.send(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
          return text('Hovered');
        }
        case 'type': {
          if (typeof args.text !== 'string') throw new Error('Missing text');
          if (await inPage(tab, isPasswordFocused)) throw new Error(PASSWORD_REFUSAL);
          await cdp.send(tab.id, 'Input.insertText', { text: args.text });
          return text('Typed');
        }
        case 'key': {
          const keys = parseKeys(args.text);
          // A key that inserts a character is typing: the password rule holds for it too. Enter submits, it does not type.
          if (keys.some((k) => k.text && k.text !== '\r') && await inPage(tab, isPasswordFocused)) throw new Error(PASSWORD_REFUSAL);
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
          const at = args.coordinate || args.ref ? await point(tab, args) : { x: v.clientWidth / 2, y: v.clientHeight / 2 };
          const amount = Math.min(Number(args.scroll_amount) || 3, 20) * 100;
          const [dx, dy] = { up: [0, -amount], down: [0, amount], left: [-amount, 0], right: [amount, 0] }[args.scroll_direction || 'down'] || [0, amount];
          await cdp.send(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: dy });
          await sleep(300);
          return text(`Scrolled ${args.scroll_direction || 'down'}`);
        }
        case 'scroll_to': {
          if (!args.ref) throw new Error('Missing ref');
          await point(tab, { ref: args.ref });
          return text(`Scrolled to ${args.ref}`);
        }
        default: throw new Error(`Unknown action: ${args.action}`);
      }
    },

    async form_input(agent, { tabId, ref, value }) {
      const tab = await allowedTab(agent, tabId);
      const r = await inPage(tab, setValue, ref, value);
      if (r?.error) throw new Error(r.error);
      return text(r.ok);
    },

    async upload_file(agent, { tabId, ref, paths, sizes = [] }) {
      if (!Array.isArray(paths) || !paths.length) throw new Error('Missing paths');
      const tab = await allowedTab(agent, tabId);
      const info = await inPage(tab, inspectFileTarget, ref ?? null);
      if (info?.error) throw new Error(info.error);
      const needMultiple = `${paths.length} files given, but this field takes one file: give one path, or the ref of a field that accepts several.`;
      let backendNodeId;
      if (info.kind === 'input') {
        // Straight into the input: no click, no system window.
        if (paths.length > 1 && !info.multiple) throw new Error(needMultiple);
        backendNodeId = await cdp.nodeOf(tab.id, fileTargetElement, ref ?? null);
        if (!backendNodeId) throw new Error(`Reference ${ref} not found: read the page again with read_page or find.`);
      } else {
        // A button or a drop zone: Chrome is told to hand the picker to us instead of opening the system window.
        await cdp.send(tab.id, 'Page.enable');
        await cdp.send(tab.id, 'Page.setInterceptFileChooserDialog', { enabled: true });
        try {
          const opened = cdp.waitForEvent(tab.id, 'Page.fileChooserOpened', FILE_CHOOSER_WAIT_MS, `No file picker opened within 10 s of clicking ${ref}: it is not a file button, or the page needs another step first.`);
          try {
            await activate(tab);
            const at = await point(tab, { ref });
            await halo?.move(tab.id, at);
            await click(tab, at);
          } catch (e) { opened.cancel(); throw e; }
          const chooser = await opened.promise;
          if (paths.length > 1 && chooser.mode !== 'selectMultiple') throw new Error(needMultiple);
          backendNodeId = chooser.backendNodeId;
          if (!backendNodeId) throw new Error('Chrome opened a file picker but did not say which input it belongs to: give the ref of the file input itself.');
        } finally {
          await cdp.send(tab.id, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
        }
      }
      await cdp.send(tab.id, 'DOM.setFileInputFiles', { files: paths, backendNodeId });
      const list = paths.map((p, i) => `${p.split(/[\\/]/).pop()} (${sizeText(sizes[i])})`).join(', ');
      return text(`Attached ${paths.length} file${paths.length > 1 ? 's' : ''} to ${ref ?? 'the file input of the page'}: ${list}. The page now holds them; it may still need a click to upload or send.`);
    },

    async javascript_exec(agent, { tabId, code }) {
      if (!code) throw new Error('Missing code');
      const tab = await allowedTab(agent, tabId);
      const r = await cdp.evaluate(tab.id, code);
      if (r.exceptionDetails) throw new Error(`Exception: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      const value = r.result.value === undefined ? String(r.result.description ?? r.result.type) : JSON.stringify(r.result.value, null, 1);
      return text(truncate(value ?? 'undefined', 20000));
    },
  };
}
