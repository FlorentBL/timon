// End-to-end check of the autonomous agents, in a throwaway Chromium profile, against a fake daemon written in this file:
// the extension connects to its stream, the agent's commands arrive as frames, run in a REAL window with a real tab group
// and real chrome.debugger input, and the answers are posted back. No agent runs, no npm dependency.
//
// Usage:  CHROMIUM_BIN=/path/to/chromium node extensions/chrome/e2e/agents.mjs [out-dir]
//   out-dir  where the screenshots (S-*.png) go, outside the repository (optional)
// CHROMIUM_NO_SANDBOX=1 adds --no-sandbox (throwaway profile only). Never point it at a personal profile.
import { spawn } from "node:child_process";
import { englishExtension, PRESENT_DIR, makeRenderer, pages, snap } from "./present.mjs";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const bin = process.env.CHROMIUM_BIN;
if (!bin) {
  console.log("skipped: set CHROMIUM_BIN to a Chromium / Chrome for Testing binary");
  process.exit(0);
}
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const extension = process.env.PRESENT_DIR ? englishExtension(resolve(import.meta.dirname, ".."), { hosts: ["stride.example"] }) : resolve(import.meta.dirname, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanups = [];
const step = (msg) => console.log(`ok: ${msg}`);
const check = (cond, msg) => { if (!cond) throw new Error(msg); };
async function until(what, fn, ms = 20_000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${last.message})` : ""}`);
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  await exited;
  clearTimeout(timer);
}
async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("devtools socket failed")); });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    id += 1;
    pending.set(id, { resolve: res, reject: rej });
    setTimeout(() => rej(new Error(`${method} got no answer`)), 20_000).unref();
    ws.send(JSON.stringify({ id, method, params }));
  });
  cleanups.push(async () => ws.close());
  return {
    send,
    async eval(expression) {
      const o = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (o.exceptionDetails) throw new Error(o.exceptionDetails.exception?.description ?? o.exceptionDetails.text);
      return o.result.value;
    },
    async shot(file, width = 380, height = 900) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
      writeFileSync(file, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    },
  };
}

// ── The fake daemon: the stream, presence and result routes, and just enough of the rest for the panel ──
const ADA_LOOK = { shape: "cloud", color: "#ff8a2a", eyes: "happy", acc: "quill" };
const TOKEN = "tcx_" + "e".repeat(40);
const streams = new Set();
const presences = [];
const results = new Map();
const waiters = new Map();
const daemon = createServer((req, res) => {
  res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
  res.setHeader("access-control-allow-headers", "authorization, content-type");
  if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end("{}"); return; }
  const path = new URL(req.url, "http://x").pathname.replace("/api/chrome-extension", "");
  if (process.env.E2E_DEBUG) console.log("daemon", req.method, path);
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const json = (o, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (path === "/autonomous/stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: ready\ndata: {}\n\n");
      streams.add(res);
      res.on("close", () => streams.delete(res)); // not req: a request "closes" once its body is read
      return;
    }
    if (path === "/control/stream") { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("event: ready\ndata: {}\n\n"); return; }
    if (path === "/autonomous/presence") { presences.push(JSON.parse(body)); return json({ ok: true }); }
    if (path === "/autonomous/result") {
      const r = JSON.parse(body);
      results.set(r.command_id, r);
      waiters.get(r.command_id)?.(r);
      return json({ ok: true });
    }
    if (path === "/me") return json({ user: { name: "E2E" }, appearance: { scheme: "light", theme: "timon" } });
    if (path === "/projects") return json({ projects: [] });
    // The presentation run gives Ada a look and a running mission, so the control room shows what she is doing.
    if (path === "/agents") return json({ agents: [PRESENT_DIR ? { name: "Ada", project: "site", emoji: null, color: "#e0b15f", icon_url: null, look: ADA_LOOK, avatar: "mascot" } : { name: "Ada" }, { name: "Bob" }] });
    if (path === "/control") return json({ missions: PRESENT_DIR ? [{ id: "m-ada", agent: "Ada", title: "Filling the waitlist form", kind: "delegated", started_at: Date.now() - 90e3, waiting: false }] : [], tasks: [], notifications: [] });
    if (path === "/pending") return json({ cards: [] });
    json({});
  });
});
await new Promise((r) => daemon.listen(0, "127.0.0.1", r));
cleanups.push(async () => { for (const s of streams) s.end(); daemon.close(); });
const base = `http://127.0.0.1:${daemon.address().port}`;

let seq = 0;
/** Sends one command down the stream, resolves with the extension's posted answer. */
async function command(agent, tool, args = {}, panelWindowId) {
  check(streams.size > 0, "the extension has no open stream");
  const id = crypto.randomUUID();
  seq += 1;
  const answer = new Promise((resolve_, reject) => {
    waiters.set(id, resolve_);
    setTimeout(() => reject(new Error(`no answer to ${tool} in 90 s`)), 90_000).unref();
  });
  for (const s of streams) s.write(`event: autonomous-command\ndata: ${JSON.stringify({ id, agent, tool, args, deadline: Date.now() + 120_000, ...(panelWindowId !== undefined ? { panel_window_id: panelWindowId } : {}) })}\n\n`);
  const t0 = Date.now();
  return answer.then((a) => { command.lastMs = Date.now() - t0; if (command.lastMs > 3000) console.error(`slow: ${tool} ${args.action ?? ''} took ${command.lastMs} ms`); return a; });
}
/** Input into the window of an agent that sits behind the person's own must not wait for Chrome's own timer (it did: 5 s a click). */
const fast = (limitMs, what) => check(command.lastMs < limitMs, `${what} took ${command.lastMs} ms (limit ${limitMs} ms): the window behind another one is held back`);
const textOf = (r) => (r.data?.content ?? []).map((c) => c.text ?? `[${c.type}]`).join("\n");

// The site of the cross-origin iframe: another host name, so another site, so another process. It is a throwaway host the
// browser is told to resolve to this server (--host-resolver-rules), the way a payment provider's host is a different one.
const PAY_HOST = "pay.test";
const paySite = createServer((req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  // A file of another site, where a redirect of the shop leads (and the person's own download of another site).
  if (req.url.startsWith("/secret.txt") || req.url.startsWith("/other.txt")) {
    const body = req.url.startsWith("/secret.txt") ? "secret body" : "other body";
    res.writeHead(200, { "content-type": "text/plain", "content-disposition": `attachment; filename="${req.url.slice(1)}"`, "content-length": body.length });
    return res.end(body);
  }
  if (req.url.startsWith("/deep")) {
    return res.end(`<!doctype html><title>Deep</title><p>Frame inside the payment frame</p><button onclick="top.postMessage('deep', '*')">Deep confirm</button>`);
  }
  res.end(`<!doctype html><title>Pay</title><p>Secure payment form</p>
<input aria-label="Card number"><input type="password" aria-label="Card PIN"><button id="pay">Pay now</button><button id="process">Process payment</button>
<button id="ask" onclick="top.postMessage('confirm:' + confirm('Pay 10 EUR?'), '*')">Confirm order</button>
<div id="state"></div><iframe src="/deep" width="260" height="60"></iframe>
<script>
document.getElementById('pay').onclick = () => top.postMessage('pay:' + document.querySelector('input').value, '*');
document.getElementById('process').onclick = () => setTimeout(() => { document.getElementById('state').textContent = 'Payment accepted'; }, 1200);
</script>`);
});
await new Promise((r) => paySite.listen(0, "127.0.0.1", r));
cleanups.push(async () => paySite.close());

const DEBUG_SECRET = "e2e-SECRET-7c1d9a";
const debugSeen = []; // what the API routes of the debug page received: the credentials really were sent
// A page with a button that changes its own title, a text field and a password field.
const page = createServer((req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  // console_messages / network_requests: a page that logs, throws, calls an API that answers, one that does not exist, one with
  // credentials in its headers, its address and its body, and a site that refuses it (CORS). With ?pw it holds a password field.
  if (req.url.startsWith("/api/")) {
    const path = req.url.split("?")[0];
    debugSeen.push({ path, auth: req.headers.authorization, key: req.headers["x-api-key"], url: req.url });
    if (path === "/api/ok") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, items: [1, 2, 3] })); }
    if (path === "/api/secure") { res.writeHead(200, { "content-type": "application/json", "set-cookie": `sid=${DEBUG_SECRET}; HttpOnly` }); return res.end(JSON.stringify({ name: "ada", access_token: DEBUG_SECRET })); }
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "nothing here" }));
  }
  if (req.url.startsWith("/debug")) {
    return res.end(`<!doctype html><title>Debug</title>${req.url.includes("pw") ? '<input type="password" aria-label="Pass">' : ""}<p>Debug page</p>
<script>
console.log('calling the API with Authorization: Bearer ${DEBUG_SECRET}');
console.error('E2E console error: the widget failed');
setTimeout(() => { throw new Error('E2E uncaught in a timer'); }, 0);
fetch('/api/ok').then((r) => r.json());
fetch('/api/missing');
fetch('/api/secure?token=${DEBUG_SECRET}&page=2', { method: 'POST', headers: { Authorization: 'Bearer ${DEBUG_SECRET}', 'X-Api-Key': '${DEBUG_SECRET}', 'content-type': 'application/json' }, body: JSON.stringify({ note: 'hello', client_secret: '${DEBUG_SECRET}' }) }).then((r) => r.json());
fetch('http://${PAY_HOST}:${paySite.address().port}/secret.txt').catch(() => {});
</script>`);
  }
  // iframes: one of the same origin, one of another site (its own process), each with a field and a button; and what wait_for waits for.
  if (req.url.startsWith("/frame-same")) {
    return res.end(`<!doctype html><title>Same</title><p>Same-origin frame</p><input aria-label="Nickname"><button onclick="parent.postMessage('same:' + document.querySelector('input').value, '*')">Save nickname</button>`);
  }
  if (req.url.startsWith("/frames")) {
    return res.end(`<!doctype html><title>Frames</title><button id="start">Start loading</button><div id="spin">Spinner</div>
<iframe src="/frame-same" width="300" height="110" style="margin:6px;border:2px solid #888"></iframe>
<iframe src="http://${PAY_HOST}:${paySite.address().port}/pay" width="340" height="300" style="margin:6px"></iframe>
<script>
addEventListener('message', (e) => { document.title = String(e.data); });
document.getElementById('start').onclick = () => setTimeout(() => { document.getElementById('spin').remove(); document.body.insertAdjacentHTML('beforeend', '<p>Loaded late</p>'); }, 1000);
</script>`);
  }
  // downloads: files served as attachments, one that redirects to the other site, one that is slow, and a page that links to them.
  if (req.url.startsWith("/files/")) {
    const name = req.url.slice("/files/".length).split("?")[0];
    if (name === "go") { res.writeHead(302, { location: `http://${PAY_HOST}:${paySite.address().port}/secret.txt` }); return res.end(); }
    const body = name === "slow.txt" ? "x".repeat(2000) : `${name} body`;
    res.writeHead(200, { "content-type": "text/plain", "content-disposition": `attachment; filename="${name}"`, "content-length": body.length });
    if (name !== "slow.txt") return res.end(body);
    res.write(body.slice(0, 1000));
    setTimeout(() => res.end(body.slice(1000)), 3000);
    return;
  }
  if (req.url.startsWith("/downloads")) {
    return res.end(`<!doctype html><title>Downloads</title><a href="/files/report.txt">Download report</a> <a href="/files/slow.txt">Download slow file</a>
<a href="blob:${site}/nothing" id="blob">Blob link</a><button onclick="setTimeout(() => { location.href = '/files/export.csv'; }, 600)">Export later</button>`);
  }
  // get_page_text on a feed: the markup of a timeline, drawn by script after the page has loaded (a spinner first, the posts a moment later).
  if (req.url.startsWith("/feed")) {
    return res.end(`<!doctype html><title>Search</title><div id="react-root"></div>
<script>
const post = (n, who, handle, when, text) => '<article data-testid="tweet" tabindex="0"><div data-testid="User-Name"><span>' + who + '</span><span>' + handle + '</span><span>·</span><a href="/' + handle.slice(1) + '/status/' + n + '"><time datetime="' + when + '">Nov ' + n + '</time></a></div>' +
  '<div style="display:contents"><div data-testid="tweetText" lang="en">' + text + '</div></div><div>' + n + ' replies</div></article>';
setTimeout(() => { document.getElementById('react-root').innerHTML = '<main role="main"><h2>Search: engines</h2><section role="region"><div aria-label="Timeline: Search timeline"><div role="progressbar" aria-label="Loading"></div></div></section></main>'; }, 100);
setTimeout(() => {
  document.querySelector('[aria-label^=Timeline]').innerHTML = '<div>' +
    post(11, 'Ada Lovelace', '@ada', '2026-11-15T10:00:00.000Z', 'First post about <b>engines</b>') +
    post(12, 'Bob Babbage', '@bob', '2026-11-15T11:30:00.000Z', 'Second post, with an <a href="/x">inner link</a>') +
    post(13, 'Cleo', '@cleo', '2026-11-16T08:00:00.000Z', 'Third post') +
    post(14, 'Dan', '@dan', '2026-11-16T09:00:00.000Z', 'Fourth post') + '</div>';
}, 1500);
</script>`);
  }
  // A page of one article: what get_page_text returned before feeds, and still does.
  if (req.url.startsWith("/post")) {
    return res.end(`<!doctype html><title>One post</title><header>Site header</header><main><article><h1>A single article</h1><p>Its first paragraph.</p><p>Its second paragraph.</p></article></main><footer>Footer</footer>`);
  }
  // upload_file: a visible file input, and a button that opens a hidden one (the usual pattern of upload widgets).
  if (req.url.startsWith("/upload")) {
    return res.end(`<!doctype html><title>Upload</title><input type="file" id="direct" aria-label="Direct file" multiple>
<button id="pick" onclick="document.getElementById('hidden').click()">Choose a photo</button><input type="file" id="hidden" hidden>
<script>for (const id of ['direct','hidden']) document.getElementById(id).addEventListener('change', (e) => { document.title = id + ':' + [...e.target.files].map((f) => f.name + '=' + f.size).join(','); });</script>`);
  }
  // upload_file on a zone with no role, as dropzone.js builds it: a clickable div, and a hidden input of its own next to the page's visible one.
  if (req.url.startsWith("/dropzone")) {
    return res.end(`<!doctype html><title>Dropzone</title><style>#drag-drop-upload{position:absolute;left:50px;top:150px;width:300px;height:100px;border:2px dashed #888;cursor:pointer}.dz-hidden-input{visibility:hidden;position:absolute;top:0;left:0;height:0;width:0}</style>
<input type="file" id="file-upload"><div id="drag-drop-upload" class="dropzone"><div class="dz-message"><span>Drop files here to upload</span></div></div>
<script>
const note = (id, files) => { document.title = id + ':' + [...files].map((f) => f.name + '=' + f.size).join(','); };
const zone = document.getElementById('drag-drop-upload');
const hidden = document.createElement('input'); hidden.type = 'file'; hidden.className = 'dz-hidden-input'; hidden.multiple = true; document.body.appendChild(hidden);
hidden.addEventListener('change', () => note('zone-input', hidden.files));
zone.addEventListener('click', () => hidden.click());
zone.addEventListener('dragover', (e) => e.preventDefault());
zone.addEventListener('drop', (e) => { e.preventDefault(); note('zone-drop', e.dataTransfer.files); });
</script>`);
  }
  // An editor in an iframe with no address, as TinyMCE builds it.
  if (req.url.startsWith("/srcdoc")) {
    return res.end(`<!doctype html><title>Editor</title><iframe id="ed" srcdoc="&lt;body&gt;&lt;p&gt;Your content goes here.&lt;/p&gt;&lt;/body&gt;"></iframe>`);
  }
  // handle_dialog: a confirm, two prompts (one asks for a password) and a "Leave site?" once the page holds unsaved work.
  if (req.url.startsWith("/dialogs")) {
    return res.end(`<!doctype html><title>Dialogs</title>
<button onclick="document.title = 'confirm:' + confirm('Delete this?')">Delete item</button>
<button onclick="document.title = 'prompt:' + prompt('Your name?', 'Ada')">Ask name</button>
<button onclick="document.title = 'secret:' + prompt('Enter your password', '')">Ask secret</button>
<button onclick="window.dirty = true; document.title = 'dirty'">Make unsaved</button>
<script>addEventListener('beforeunload', (e) => { if (window.dirty) { e.preventDefault(); e.returnValue = ''; } });</script>`);
  }
  // left_click_drag: a native HTML5 sortable list, a drop zone that lists the files it receives, a pad that follows the mouse.
  if (req.url.startsWith("/dnd")) {
    return res.end(`<!doctype html><title>Drag</title><style>li{padding:14px;margin:4px;background:#eee;list-style:none;width:200px}#zone{width:300px;height:100px;border:2px dashed #888;margin:12px}#pad{width:300px;height:100px;background:#cde;margin:12px}</style>
<ul id="list"><li draggable="true" tabindex="0">Alpha</li><li draggable="true" tabindex="0">Beta</li><li draggable="true" tabindex="0">Gamma</li></ul>
<div id="zone" role="button" aria-label="Drop zone" tabindex="0">Drop files here</div>
<div id="pad" role="button" aria-label="Pad"></div>
<script>
let dragged = null;
const list = document.getElementById('list');
const order = () => [...list.children].map((li) => li.textContent).join('');
list.addEventListener('dragstart', (e) => { dragged = e.target; e.dataTransfer.setData('text/plain', e.target.textContent); });
list.addEventListener('dragover', (e) => e.preventDefault());
list.addEventListener('drop', (e) => { e.preventDefault(); const to = e.target.closest('li'); if (to && dragged && to !== dragged) list.insertBefore(dragged, to); document.title = 'order:' + order(); });
const zone = document.getElementById('zone');
zone.addEventListener('dragover', (e) => e.preventDefault());
zone.addEventListener('drop', (e) => { e.preventDefault(); document.title = 'files:' + [...e.dataTransfer.files].map((f) => f.name + '=' + f.size).join(','); });
const pad = document.getElementById('pad'); let down = null; let moves = 0;
pad.addEventListener('mousedown', (e) => { down = [e.offsetX, e.offsetY]; moves = 0; });
pad.addEventListener('mousemove', () => { if (down) moves += 1; });
addEventListener('mouseup', (e) => { if (down) document.title = 'pad:' + moves + ':' + Math.round(e.clientX - pad.getBoundingClientRect().left); down = null; });
</script>`);
  }
  res.end(pages.waitlist().replace("<title>Join the waitlist · Stride</title>", `<title>Join the waitlist · Stride${PRESENT_DIR ? "" : ` ${req.url}`}</title>`));
});
await new Promise((r) => page.listen(0, "127.0.0.1", r));
cleanups.push(async () => page.close());
const site = PRESENT_DIR ? "http://stride.example" : `http://127.0.0.1:${page.address().port}`;

const profile = mkdtempSync(join(tmpdir(), "timon-agents-e2e-"));
cleanups.push(async () => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
// Downloads go to a folder of their own, never to the person's: the profile is told so before Chrome starts.
const downloadDir = mkdtempSync(join(tmpdir(), "timon-downloads-e2e-"));
cleanups.push(async () => rmSync(downloadDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
mkdirSync(join(profile, "Default"), { recursive: true });
writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: downloadDir, prompt_for_download: false }, savefile: { default_directory: downloadDir } }));
const port = 9222 + Math.floor(Math.random() * 500);
const browser = spawn(bin, [
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--load-extension=${extension}`,
  `--disable-extensions-except=${extension}`, `--host-resolver-rules=${[...(PRESENT_DIR ? [`MAP stride.example 127.0.0.1:${page.address().port}`] : []), `MAP ${PAY_HOST} 127.0.0.1:${paySite.address().port}`].join(", ")}`, "--no-first-run", `--lang=${process.env.CAPTURE_LANG ?? "en-US"}`, "--no-default-browser-check", "--headless=new",
  ...(process.env.CHROMIUM_NO_SANDBOX === "1" ? ["--no-sandbox"] : []), "about:blank",
], { stdio: "ignore" });
cleanups.push(() => stop(browser));
const cdp = `http://127.0.0.1:${port}`;
const targets = async () => (await fetch(`${cdp}/json/list`)).json();

let failed = false;
try {
  const worker = await until("the service worker", async () => (await targets()).find((t) => t.type === "service_worker" && t.url.endsWith("/src/background.js")));
  const extId = new URL(worker.url).host;
  const sw = await attach(worker.webSocketDebuggerUrl);
  await until("the worker's extension context", async () => (await sw.eval("typeof chrome")) === "object" && (await sw.eval("typeof chrome.storage")) === "object");

  // Pair by writing the connection (the pairing flow itself has its own e2e), settings left at their defaults (the mode is on by default; step 1 turns it off explicitly).
  await sw.eval(`chrome.storage.local.set({ 'timon.connection': { baseUrl: ${JSON.stringify(base)}, token: ${JSON.stringify(TOKEN)} } })`);
  // The service worker cannot message itself: it creates the offscreen document the way ensureOffscreen() does.
  await sw.eval("chrome.offscreen.createDocument({ url: 'src/offscreen.html', reasons: ['WORKERS'], justification: 'e2e' })");
  await until("the stream of commands", () => streams.size > 0, 30_000).catch(async (e) => {
    const off = (await targets()).find((t) => t.url.includes("offscreen.html"));
    const msg = off ? await (await attach(off.webSocketDebuggerUrl)).eval(`(async () => { const c = await chrome.runtime.sendMessage({ type: 'get-connection' }); try { const r = await fetch(c.connection.baseUrl + '/api/chrome-extension/me', { headers: { authorization: 'Bearer ' + c.connection.token } }); return 'me ' + r.status + ' ' + JSON.stringify(c); } catch (x) { return 'fetch failed: ' + x.message + ' ' + JSON.stringify(c); } })()`) : "no offscreen document";
    throw new Error(`${e.message}; ${msg}`);
  });
  step("the extension followed the daemon's stream of commands");

  // 1. an explicit opt-out is honoured (the default, never set, is on)
  await until("a presence", () => presences.length > 0, 60_000);
  await sw.eval(`chrome.storage.local.set({ 'timon.agents.enabled': false })`);
  await until("the presence that says it is off", () => presences.at(-1)?.enabled === false);
  let r = await command("Ada", "tabs_create", { url: `${site}/a` });
  check(!r.ok && /switched off/.test(r.error), `the mode must be off when explicitly disabled: ${JSON.stringify(r)}`);
  const windowsBefore = (await targets()).filter((t) => t.type === "page").length;
  check(windowsBefore === 1, "a window was opened while the mode was off");
  step("explicitly off: the agent is told so and no window opens");

  // 2. switch it on
  await sw.eval(`chrome.storage.local.set({ 'timon.agents.enabled': true, 'timon.agents.label': 'Work', 'timon.agents.account': 'e2e@work.test' })`);
  await until("the presence that says it is on", () => presences.at(-1)?.enabled === true && presences.at(-1)?.label === "Work");
  step("presence tells the daemon the mode is on, with the profile name and account");

  // 3. one window and one tab group per agent
  r = await command("Ada", "tabs_create", { url: `${site}/a` });
  check(r.ok, `tabs_create: ${JSON.stringify(r)}`);
  r = await command("Bob", "tabs_create", { url: `${site}/b` });
  check(r.ok, `tabs_create Bob: ${JSON.stringify(r)}`);
  const state = await sw.eval(`(async () => {
    const groups = await chrome.tabGroups.query({});
    const wins = await chrome.windows.getAll({ populate: true });
    return { groups: groups.map((g) => g.title).sort(), windows: wins.length };
  })()`);
  check(JSON.stringify(state.groups) === JSON.stringify(["Timon · Ada", "Timon · Bob"]), `tab groups: ${JSON.stringify(state)}`);
  check(state.windows >= 3, `each agent has its own window: ${JSON.stringify(state)}`);
  step(`one window and one tab group per agent: ${state.groups.join(", ")}`);

  // 4. the agents never see each other's tabs
  const adaTabs = textOf(await command("Ada", "tabs_context"));
  check(adaTabs.includes(`${site}/a`) && !adaTabs.includes(`${site}/b`), `Ada sees: ${adaTabs}`);
  const bobTabId = Number(textOf(await command("Bob", "tabs_context")).match(/tabId=(\d+)/)[1]);
  r = await command("Ada", "get_page_text", { tabId: bobTabId });
  check(!r.ok && /does not belong to Ada/.test(r.error), `Ada reached Bob's tab: ${JSON.stringify(r)}`);
  step("an agent cannot read or touch another agent's tab");

  // 5. read the page, find, real click through chrome.debugger
  r = await command("Ada", "get_page_text");
  check(r.ok && /waitlist/.test(textOf(r)), `get_page_text: ${textOf(r)}`);
  r = await command("Ada", "find", { query: "Join the waitlist" });
  const ref = textOf(r).match(/\[(ref_\d+)\]/)?.[1];
  check(ref, `find gave no ref: ${textOf(r)}`);
  r = await command("Ada", "computer", { action: "left_click", ref });
  check(r.ok, `click: ${JSON.stringify(r)}`);
  r = await command("Ada", "tabs_context");
  check(/clicked/.test(textOf(r)), `the real click did not reach the page: ${textOf(r)}`);
  step("find returned a ref, and a real click (chrome.debugger) changed the page");

  // 6. typing: a text field takes it, a password field never does
  r = await command("Ada", "find", { query: "Your name" });
  const field = textOf(r).match(/\[(ref_\d+)\]/)[1];
  await command("Ada", "computer", { action: "left_click", ref: field });
  r = await command("Ada", "computer", { action: "type", text: "Ada" });
  check(r.ok, `type in a text field: ${JSON.stringify(r)}`);
  r = await command("Ada", "find", { query: "Secret" });
  const secret = textOf(r).match(/\[(ref_\d+)\]/)[1];
  r = await command("Ada", "form_input", { ref: secret, value: "hunter2" });
  check(!r.ok && /Password fields are off limits/.test(r.error), `form_input in a password field: ${JSON.stringify(r)}`);
  await command("Ada", "computer", { action: "left_click", ref: secret });
  r = await command("Ada", "computer", { action: "type", text: "hunter2" });
  check(!r.ok && /Password fields are off limits/.test(r.error), `type in a password field: ${JSON.stringify(r)}`);
  r = await command("Ada", "computer", { action: "key", text: "h" });
  check(!r.ok && /Password fields are off limits/.test(r.error), `key in a password field: ${JSON.stringify(r)}`);
  step("typing works in a text field and is refused in a password field (text, key and form_input)");

  {
    const adaTab = (await targets()).find((t) => t.type === "page" && t.url === `${site}/a`);
    const adaPage = await attach(adaTab.webSocketDebuggerUrl);
    check(await adaPage.eval("!!document.getElementById('__timon_halo')"), "the extension shows the halo on the agent's page");
    step("the agent's page shows the halo while it acts");
  }
  if (PRESENT_DIR) {
    // The set's picture: Ada's own window (halo, her mascot, the name typed, the secret left empty) next to the control
    // room that says what she is doing. Nothing is staged: the halo is what the extension draws for an autonomous agent.
    // A panel of its own for the picture, opened now: later steps add tabs and windows to what the control room lists.
    const shotTarget = await (await fetch(`${cdp}/json/new?${encodeURIComponent(`chrome-extension://${extId}/src/sidepanel.html`)}`, { method: "PUT" })).json();
    const panel = await attach(shotTarget.webSocketDebuggerUrl);
    await until("the panel", () => panel.eval("!!document.querySelector('#app')?.children.length"));
    await panel.eval(`(async () => { const { go } = await import('./views/router.js'); go('control'); })()`).catch(() => {});
    await until("Ada in the control room", () => panel.eval("document.body.innerText.includes('Filling the waitlist form')"), 20_000);
    const tab = (await targets()).find((t) => t.type === "page" && t.url === `${site}/a`);
    const win = await attach(tab.webSocketDebuggerUrl);
    // The halo and Ada's mascot are the product's: the extension drew them on the page while Ada acted. The mascot
    // goes next to the name field she filled.
    r = await command("Ada", "computer", { action: "hover", ref: field });
    check(r.ok, `hover: ${JSON.stringify(r)}`);
    check((await win.eval("document.getElementById('u').value")) === "Ada" && (await win.eval("document.getElementById('p').value")) === "", "the name is filled and the secret is empty");
    await win.eval("document.activeElement?.blur(); document.title = 'Join the waitlist · Stride'"); // the test page retitles itself on click: the picture shows the real one
    await panel.eval("true");
    await new Promise((r) => setTimeout(r, 2500)); // the Control view repaints its agent rows on a timer
    const renderer = await makeRenderer({ cdpBase: cdp, attach, openTab: async (u) => (await fetch(`${cdp}/json/new?${encodeURIComponent(u)}`, { method: "PUT" })).json() });
    await snap({ name: "agent-window", panel, page: win, title: "Join the waitlist · Stride", url: "stride.example/waitlist", renderer, group: "Timon · Ada" });
    await renderer.close();
    await fetch(`${cdp}/json/close/${shotTarget.id}`).catch(() => {});
  }
  // 7. screenshot
  r = await command("Ada", "computer", { action: "screenshot" });
  check(r.ok && r.data.content.some((c) => c.type === "image" && c.data.length > 1000), "no screenshot image");
  step("screenshot returned an image");

  // 7b. upload_file: straight into an input, and through a button whose picker the system window never shows
  {
    const dir = mkdtempSync(join(tmpdir(), "timon-upload-e2e-"));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const a = join(dir, "a.txt"); const b = join(dir, "b.txt"); writeFileSync(a, "hello"); writeFileSync(b, "hello world");
    r = await command("Bob", "navigate", { url: `${site}/upload` });
    check(r.ok, `navigate to the upload page: ${JSON.stringify(r)}`);
    const titleOf = async () => textOf(await command("Bob", "tabs_context"));
    r = await command("Bob", "upload_file", { paths: [a, b], sizes: [5, 11] });
    check(!r.ok && /2 file inputs/.test(r.error), `two inputs and no ref: ${JSON.stringify(r)}`);
    const direct = textOf(await command("Bob", "find", { query: "Direct file" })).match(/\[(ref_\d+)\]/)[1];
    r = await command("Bob", "upload_file", { ref: direct, paths: [a, b], sizes: [5, 11] });
    check(r.ok && /a\.txt \(5 B\), b\.txt \(11 B\)/.test(textOf(r)), `upload into a file input: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("direct:a.txt=5,b.txt=11"), `the page did not receive the files: ${await titleOf()}`);
    const pick = textOf(await command("Bob", "find", { query: "Choose a photo" })).match(/\[(ref_\d+)\]/)[1];
    r = await command("Bob", "upload_file", { ref: pick, paths: [a, b], sizes: [5, 11] });
    check(!r.ok && /takes one file/.test(r.error), `two files for a single-file picker: ${JSON.stringify(r)}`);
    r = await command("Bob", "upload_file", { ref: pick, paths: [b], sizes: [11] });
    check(r.ok, `upload through a button: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("hidden:b.txt=11"), `the page did not receive the file through the button: ${await titleOf()}`);
    step("upload_file fills a file input and the picker of a button, with no system window");

    // A drop zone made of a plain div: no ref for it, two file inputs on the page. Aimed at by selector, then by point.
    r = await command("Bob", "navigate", { url: `${site}/dropzone` });
    check(r.ok, `navigate to the dropzone page: ${JSON.stringify(r)}`);
    r = await command("Bob", "upload_file", { paths: [a], sizes: [5] });
    check(!r.ok && /2 file inputs/.test(r.error), `two inputs and no target: ${JSON.stringify(r)}`);
    const outline = textOf(await command("Bob", "read_page", { filter: "interactive" }));
    check(/Drop files here to upload" \[ref_\d+\]/.test(outline), `read_page must give the drop zone a ref: ${outline}`);
    r = await command("Bob", "upload_file", { selector: "#drag-drop-upload", paths: [a, b], sizes: [5, 11] });
    check(r.ok && /Attached 2 files/.test(textOf(r)), `upload on the zone by selector: ${JSON.stringify(r)}`);
    fast(5000, "upload_file by selector in the window behind Ada's");
    check((await titleOf()).includes("zone-input:a.txt=5,b.txt=11"), `the zone's own input must receive the files: ${await titleOf()}`);
    r = await command("Bob", "upload_file", { selector: "#drag-drop-upload", paths: [b], sizes: [11], method: "drop" });
    check(r.ok && /^Dropped 1 file/.test(textOf(r)), `drop by selector: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("zone-drop:b.txt=11"), `the zone must receive the drop: ${await titleOf()}`);
    r = await command("Bob", "upload_file", { selector: "#nothing-here", paths: [a], sizes: [5] });
    check(!r.ok && /No element matches #nothing-here/.test(r.error), `a selector with no match: ${JSON.stringify(r)}`);
    r = await command("Bob", "upload_file", { selector: "#drag-drop-upload", coordinate: [200, 200], paths: [a], sizes: [5] });
    check(!r.ok && /only one of/i.test(r.error), `selector and coordinate together: ${JSON.stringify(r)}`);
    r = await command("Bob", "navigate", { url: `${site}/dropzone` });
    r = await command("Bob", "computer", { action: "screenshot" });
    check(r.ok, `screenshot before aiming by point: ${JSON.stringify(r)}`);
    r = await command("Bob", "upload_file", { coordinate: [200, 200], paths: [b], sizes: [11], method: "drop" });
    check(r.ok && /^Dropped 1 file/.test(textOf(r)), `drop by point: ${JSON.stringify(r)}`);
    fast(5000, "upload_file by point in the window behind Ada's");
    check((await titleOf()).includes("zone-drop:b.txt=11"), `the point must reach the zone: ${await titleOf()}`);
    r = await command("Bob", "upload_file", { coordinate: [200, 200], paths: [a], sizes: [5] });
    check(r.ok && /Attached 1 file/.test(textOf(r)), `picker by point: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("zone-input:a.txt=5"), `the picker must be filled through the point: ${await titleOf()}`);
    step("upload_file reaches a drop zone with no ref by selector and by point, and read_page lists it");

    // An iframe with no address gets a readable label.
    // In a tab of its own: the frames of a tab are numbered for its whole life, and the iframes section below counts on its own.
    r = await command("Bob", "tabs_create", { url: `${site}/srcdoc` });
    check(r.ok, `open the srcdoc page: ${JSON.stringify(r)}`);
    const editorTab = Number(/tabId=(\d+)/.exec(textOf(r))[1]);
    const frameText = textOf(await command("Bob", "get_page_text", { tabId: editorTab }));
    await command("Bob", "tabs_close", { tabId: editorTab });
    check(/\[frame: same-origin \(about:srcdoc\)\]\nYour content goes here\./.test(frameText), `srcdoc frame label: ${frameText}`);
    check(!frameText.includes("[frame: ://]"), `the label must not be "://": ${frameText}`);
    step("an iframe with no address is labelled same-origin (about:srcdoc)");
  }

  // 7c. handle_dialog: a page dialog is reported at once, blocks only its own tab, and is answered by the agent
  {
    r = await command("Bob", "navigate", { url: `${site}/dialogs` });
    check(r.ok, `navigate to the dialogs page: ${JSON.stringify(r)}`);
    const titleOf = async () => textOf(await command("Bob", "tabs_context"));
    const refOf = async (query) => textOf(await command("Bob", "find", { query })).match(/\[(ref_\d+)\]/)[1];
    r = await command("Bob", "handle_dialog", { action: "accept" });
    check(!r.ok && /No dialog is open/.test(r.error), `no dialog yet: ${JSON.stringify(r)}`);
    r = await command("Bob", "computer", { action: "left_click", ref: await refOf("Delete item") });
    check(r.ok && /confirm dialog opened on this tab: "Delete this\?"/.test(textOf(r)), `a click that opens a confirm must say so: ${JSON.stringify(r)}`);
    fast(1000, "a click in the window behind Ada's");
    const t0 = Date.now();
    for (const [tool, args] of [["get_page_text", {}], ["read_page", {}], ["computer", { action: "screenshot" }], ["navigate", { url: `${site}/upload` }]]) {
      r = await command("Bob", tool, args);
      check(!r.ok && /A confirm dialog is open on this tab: "Delete this\?"\. Answer it with handle_dialog/.test(r.error), `${tool} must fail at once on a blocked tab: ${JSON.stringify(r)}`);
    }
    check(Date.now() - t0 < 5000, `blocked tools took ${Date.now() - t0} ms`);
    r = await command("Ada", "tabs_context");
    check(r.ok, "another agent is not blocked");
    r = await command("Bob", "handle_dialog", { action: "dismiss" });
    check(r.ok && /Dismissed the confirm dialog/.test(textOf(r)), `dismiss: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("confirm:false"), `the page must see Cancel: ${await titleOf()}`);
    r = await command("Bob", "computer", { action: "left_click", ref: await refOf("Ask name") });
    check(r.ok && /prompt dialog opened/.test(textOf(r)), `prompt: ${JSON.stringify(r)}`);
    r = await command("Bob", "handle_dialog", { action: "accept", prompt_text: "Bob" });
    check(r.ok, `accept the prompt: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("prompt:Bob"), `the page must receive the text: ${await titleOf()}`);
    r = await command("Bob", "computer", { action: "left_click", ref: await refOf("Ask secret") });
    r = await command("Bob", "handle_dialog", { action: "accept", prompt_text: "hunter2" });
    check(!r.ok && /Password fields are off limits/.test(r.error), `a password prompt must be refused: ${JSON.stringify(r)}`);
    r = await command("Bob", "handle_dialog", { action: "dismiss" });
    check(r.ok, "dismiss the password prompt");
    // "Leave site?": navigating away from a page with unsaved work
    await command("Bob", "computer", { action: "left_click", ref: await refOf("Make unsaved") });
    r = await command("Bob", "navigate", { url: `${site}/upload` });
    check(r.ok && /beforeunload dialog opened/.test(textOf(r)), `navigate away from an unsaved page: ${JSON.stringify(r)}`);
    r = await command("Bob", "handle_dialog", { action: "dismiss" });
    check(r.ok, `stay on the page: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("dirty"), `the page was kept: ${await titleOf()}`);
    r = await command("Bob", "navigate", { url: `${site}/upload` });
    check(r.ok && /beforeunload dialog opened/.test(textOf(r)), "the dialog is back");
    r = await command("Bob", "handle_dialog", { action: "accept" });
    check(r.ok, `leave the page: ${JSON.stringify(r)}`);
    await new Promise((resolve) => setTimeout(resolve, 800));
    check((await titleOf()).includes("Upload"), `the navigation went through after Leave: ${await titleOf()}`);
    step("handle_dialog: a confirm, prompts, a password refusal and a beforeunload, with the blocked tab failing fast");
  }

  // 7d. left_click_drag: a native HTML5 sortable list, the mouse path of a pad, and files dropped on a drop zone
  {
    const dir = mkdtempSync(join(tmpdir(), "timon-drop-e2e-"));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const a = join(dir, "clip.txt"); const b = join(dir, "notes.txt"); writeFileSync(a, "hello"); writeFileSync(b, "hello world");
    r = await command("Bob", "navigate", { url: `${site}/dnd` });
    check(r.ok, `navigate to the drag page: ${JSON.stringify(r)}`);
    const titleOf = async () => textOf(await command("Bob", "tabs_context"));
    const refOf = async (query) => textOf(await command("Bob", "find", { query })).match(/\[(ref_\d+)\]/)[1];
    r = await command("Bob", "computer", { action: "left_click_drag", start_ref: await refOf("Alpha"), ref: await refOf("Gamma") });
    check(r.ok && /native drag/.test(textOf(r)), `native drag by ref: ${JSON.stringify(r)}`);
    fast(5000, "a native drag of ten steps in the window behind Ada's");
    check((await titleOf()).includes("order:BetaAlphaGamma"), `Alpha must move before Gamma: ${await titleOf()}`);
    const pad = await refOf("Pad");
    r = await command("Bob", "computer", { action: "left_click_drag", start_ref: pad, ref: pad });
    check(r.ok, `drag on the pad: ${JSON.stringify(r)}`);
    fast(5000, "a drag of ten mouse moves in the window behind Ada's");
    r = await command("Bob", "upload_file", { ref: await refOf("Drop zone"), paths: [a, b], sizes: [5, 11], method: "drop" });
    check(r.ok && /Dropped 2 files/.test(textOf(r)), `drop: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("files:clip.txt=5,notes.txt=11"), `the zone must list the files: ${await titleOf()}`);
    r = await command("Bob", "navigate", { url: `${site}/dnd` });
    r = await command("Bob", "upload_file", { ref: await refOf("Drop zone"), paths: [b], sizes: [11] });
    check(r.ok && /dropped on the element instead/.test(textOf(r)), `auto falls back to a drop: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("files:notes.txt=11"), `auto drop result: ${await titleOf()}`);
    step("left_click_drag: native drag-and-drop, mouse path, and files dropped on a zone");
  }


  // 7e. iframes: read, act and wait inside a frame of the same origin and one of another site (a process of its own)
  {
    r = await command("Bob", "navigate", { url: `${site}/frames` });
    check(r.ok, `navigate to the frames page: ${JSON.stringify(r)}`);
    const titleOf = async () => textOf(await command("Bob", "tabs_context"));
    const own = new URL(site).origin;
    const pay = `http://${PAY_HOST}:${paySite.address().port}`;
    const outline = textOf(await command("Bob", "read_page"));
    check(outline.includes(`[frame: ${own}]`) && /textbox "Nickname" \[ref_f1_\d+\]/.test(outline), `read_page must list the same-origin frame: ${outline}`);
    check(outline.includes(`[frame: ${pay}]`) && /textbox "Card number" \[ref_f2_\d+\]/.test(outline) && /button "Pay now" \[ref_f2_\d+\]/.test(outline), `read_page must list the cross-origin frame: ${outline}`);
    check(/button "Deep confirm" \[ref_f3_\d+\]/.test(outline), `read_page must list the frame inside the frame: ${outline}`);
    // The test is only worth something if the second frame really is in another process: Chrome lists such a frame as a target of its own.
    check((await targets()).some((t) => t.type === "iframe" && t.url.startsWith(pay)), "the cross-origin frame is not out of process: the test would not reach the session path");
    const content = textOf(await command("Bob", "get_page_text"));
    check(content.includes("Same-origin frame") && content.includes("Secure payment form") && content.includes(`[frame: ${pay}]`), `get_page_text must include the frames: ${content}`);
    const refIn = async (query, frame) => textOf(await command("Bob", "find", { query })).match(new RegExp(`\\[(ref_f${frame}_\\d+)\\]`))?.[1];
    const nickname = await refIn("Nickname", 1);
    const save = await refIn("Save nickname", 1);
    const card = await refIn("Card number", 2);
    const payNow = await refIn("Pay now", 2);
    const pin = await refIn("Card PIN", 2);
    const deep = await refIn("Deep confirm", 3);
    check(nickname && save && card && payNow && pin && deep, `find must give a ref in each frame: ${[nickname, save, card, payNow, pin, deep]}`);

    // the same-origin frame: form_input, then a real click on the button inside it
    r = await command("Bob", "form_input", { ref: nickname, value: "Bob" });
    check(r.ok, `form_input in the same-origin frame: ${JSON.stringify(r)}`);
    r = await command("Bob", "computer", { action: "left_click", ref: save });
    check(r.ok, `click in the same-origin frame: ${JSON.stringify(r)}`);
    fast(1000, "a click in an iframe of the window behind");
    check((await titleOf()).includes("same:Bob"), `the click did not reach the frame's button: ${await titleOf()}`);

    // the frame of another site: a real click focuses the field, the text goes in, the button inside it posts it to the page
    r = await command("Bob", "computer", { action: "left_click", ref: card });
    check(r.ok, `click in the cross-origin frame: ${JSON.stringify(r)}`);
    fast(1000, "a click in an iframe of another site, in the window behind");
    r = await command("Bob", "computer", { action: "type", text: "4242" });
    check(r.ok, `type in the cross-origin frame: ${JSON.stringify(r)}`);
    r = await command("Bob", "computer", { action: "left_click", ref: payNow });
    check(r.ok, `click on the button of the cross-origin frame: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("pay:4242"), `the cross-origin frame did not receive the click and the text: ${await titleOf()}`);
    r = await command("Bob", "computer", { action: "left_click", ref: deep });
    check(r.ok, `click on the frame inside the cross-origin frame: ${JSON.stringify(r)}`);
    check((await titleOf()).includes("deep"), `the nested frame did not receive the click: ${await titleOf()}`);
    r = await command("Bob", "computer", { action: "scroll_to", ref: payNow });
    check(r.ok, `scroll_to in a frame: ${JSON.stringify(r)}`);

    // the password rule holds in the frame: not set, not typed into
    r = await command("Bob", "form_input", { ref: pin, value: "1234" });
    check(!r.ok && /Password fields are off limits/.test(r.error), `form_input in a password field of a frame: ${JSON.stringify(r)}`);
    await command("Bob", "computer", { action: "left_click", ref: pin });
    r = await command("Bob", "computer", { action: "type", text: "1234" });
    check(!r.ok && /Password fields are off limits/.test(r.error), `type in a password field of a frame: ${JSON.stringify(r)}`);
    r = await command("Bob", "computer", { action: "key", text: "1" });
    check(!r.ok && /Password fields are off limits/.test(r.error), `key in a password field of a frame: ${JSON.stringify(r)}`);

    // wait_for: a text of the page, a text of the cross-origin frame, an element that goes, a delay that runs out
    await command("Bob", "computer", { action: "left_click", ref: textOf(await command("Bob", "find", { query: "Start loading" })).match(/\[(ref_\d+)\]/)[1] });
    r = await command("Bob", "wait_for", { selector: "#spin", state: "hidden", timeout_s: 10 });
    check(r.ok && /^Gone: the selector #spin/.test(textOf(r)), `wait_for hidden: ${JSON.stringify(r)}`);
    r = await command("Bob", "wait_for", { text: "loaded LATE", timeout_s: 10 });
    check(r.ok && /^Found: the text "loaded LATE" is visible after 0\.0 s/.test(textOf(r)), `wait_for a text already shown: ${JSON.stringify(r)}`);
    await command("Bob", "computer", { action: "left_click", ref: await refIn("Process payment", 2) });
    const t1 = Date.now();
    r = await command("Bob", "wait_for", { text: "Payment accepted", timeout_s: 15 });
    check(r.ok && /^Found: the text "Payment accepted"/.test(textOf(r)) && Date.now() - t1 < 8000, `wait_for a text in the cross-origin frame: ${JSON.stringify(r)} after ${Date.now() - t1} ms`);
    r = await command("Bob", "wait_for", { text: "never shown", timeout_s: 1 });
    check(r.ok && /^Timed out after 1\.\d s: the text "never shown" is still not visible\.$/.test(textOf(r)), `wait_for must give up with the time waited: ${JSON.stringify(r)}`);

    // a dialog opened from the frame of another site (a process of its own): the click says so, the tab is blocked, and it is answered in that frame
    {
      const ask = await refIn("Confirm order", 2);
      check(ask, "find must give a ref for the button of the cross-origin frame");
      r = await command("Bob", "computer", { action: "left_click", ref: ask });
      check(r.ok && /confirm dialog opened on this tab: "Pay 10 EUR\?"/.test(textOf(r)), `a click in a frame of another site that opens a confirm must say so: ${JSON.stringify(r)}`);
      fast(1500, "a click in a frame of another site that opens a dialog");
      const t3 = Date.now();
      r = await command("Bob", "wait_for", { text: "anything", timeout_s: 30 });
      check(!r.ok && /A confirm dialog is open on this tab: "Pay 10 EUR\?"/.test(r.error) && Date.now() - t3 < 3000, `wait_for with the dialog of a cross-origin frame open: ${JSON.stringify(r)}`);
      r = await command("Bob", "read_page");
      check(!r.ok && /dialog is open on this tab/.test(r.error), `read_page with the dialog of a cross-origin frame open: ${JSON.stringify(r)}`);
      r = await command("Bob", "handle_dialog", { action: "accept" });
      check(r.ok && /Accepted the confirm dialog: "Pay 10 EUR\?"/.test(textOf(r)), `accept the dialog of the cross-origin frame: ${JSON.stringify(r)}`);
      check((await titleOf()).includes("confirm:true"), `the frame must see OK: ${await titleOf()}`);
      r = await command("Bob", "computer", { action: "left_click", ref: await refIn("Confirm order", 2) });
      check(r.ok && /confirm dialog opened/.test(textOf(r)), `the dialog again: ${JSON.stringify(r)}`);
      r = await command("Bob", "handle_dialog", { action: "dismiss" });
      check(r.ok && (await titleOf()).includes("confirm:false"), `dismiss the dialog of the cross-origin frame: ${JSON.stringify(r)}`);
    }

    // a frame of a blocked site stays unreadable, and nothing in it can be acted on
    await sw.eval(`chrome.storage.local.set({ 'timon.agents.blocked': { '${PAY_HOST}': { agent: 'user', at: 'x' } } })`);
    const blocked = textOf(await command("Bob", "read_page"));
    check(blocked.includes(`[frame: ${pay}] not readable: The user blocked ${PAY_HOST}`) && !blocked.includes("Card number"), `a blocked frame must stay unreadable: ${blocked}`);
    check(!textOf(await command("Bob", "get_page_text")).includes("Secure payment form"), "the text of a blocked frame must not be read");
    r = await command("Bob", "computer", { action: "left_click", ref: card });
    check(!r.ok && new RegExp(`blocked ${PAY_HOST}`).test(r.error), `a click in a blocked frame: ${JSON.stringify(r)}`);
    r = await command("Bob", "wait_for", { text: "Secure payment form", timeout_s: 1 });
    check(r.ok && /^Timed out/.test(textOf(r)), `wait_for must not see into a blocked frame: ${JSON.stringify(r)}`);
    await sw.eval("chrome.storage.local.set({ 'timon.agents.blocked': {} })");

    // a dialog open: wait_for fails at once instead of waiting on a blocked page
    r = await command("Bob", "navigate", { url: `${site}/dialogs` });
    await command("Bob", "computer", { action: "left_click", ref: textOf(await command("Bob", "find", { query: "Delete item" })).match(/\[(ref_\d+)\]/)[1] });
    const t2 = Date.now();
    r = await command("Bob", "wait_for", { text: "anything", timeout_s: 30 });
    check(!r.ok && /dialog is open on this tab/.test(r.error) && Date.now() - t2 < 3000, `wait_for with a dialog open: ${JSON.stringify(r)}`);
    r = await command("Bob", "handle_dialog", { action: "dismiss" });
    check(r.ok, `dismiss the dialog: ${JSON.stringify(r)}`);
    step("iframes: read_page, find, get_page_text, clicks, typing and wait_for work in a same-origin frame, a cross-origin one and a nested one; blocked frames and password fields stay off limits");
  }

  // 7f. downloads: what the agent's own tabs fetched, download_file, and the person's own downloads left alone
  {
    const names = () => readdirSync(downloadDir).sort();
    const content = (name) => readFileSync(join(downloadDir, name), "utf8");
    const listOf = async (agent = "Bob") => textOf(await command(agent, "downloads_list"));
    const refOf = async (query) => textOf(await command("Bob", "find", { query })).match(/\[(ref_\d+)\]/)[1];
    r = await command("Bob", "navigate", { url: `${site}/downloads` });
    check(r.ok, `navigate to the downloads page: ${JSON.stringify(r)}`);
    check(/No download has started from your tabs/.test(await listOf()), `nothing downloaded yet: ${await listOf()}`);

    // a click on a link that answers with a file, and a page that starts one a moment after the click
    r = await command("Bob", "computer", { action: "left_click", ref: await refOf("Download report") });
    check(r.ok, `click on the download link: ${JSON.stringify(r)}`);
    const listed = await until("the download started by the click", async () => { const t = await listOf(); return /report\.txt · complete/.test(t) ? t : null; });
    const reported = listed.match(/· (\S*report\.txt) · started by the page/)?.[1];
    check(reported && realpathSync(reported) === realpathSync(join(downloadDir, "report.txt")), `downloads_list must give the final path: ${listed}`);
    check(content("report.txt") === "report.txt body" && /· 15 B ·/.test(listed), `the file or its size is wrong: ${listed}`);
    r = await command("Bob", "computer", { action: "left_click", ref: await refOf("Export later") });
    await until("the download that follows a click", async () => /export\.csv · complete/.test(await listOf()));
    step("downloads_list: a download a page starts after the agent's click is listed with its name, state, size and final path");

    // the person's own download, from another site, is not the agent's; neither agent is told of it
    await sw.eval(`chrome.downloads.download({ url: 'http://${PAY_HOST}:${paySite.address().port}/other.txt', saveAs: false })`);
    await until("the person's own file", async () => names().includes("other.txt"));
    check(!(await listOf()).includes("other.txt") && !(await listOf("Ada")).includes("other.txt"), "the person's download was given to an agent");
    check(/No download has started/.test(await listOf("Ada")), `another agent's list must be empty: ${await listOf("Ada")}`);
    step("the person's own downloads, and another agent's, are never listed");

    // download_file: an address, a link by ref, a relative address; a name already taken is kept, the new file gets another
    r = await command("Bob", "download_file", { url: `${site}/files/report.txt` });
    check(r.ok && /^Downloaded: id \d+ · report \(1\)\.txt · complete · 15 B · \S+report \(1\)\.txt · by download_file/.test(textOf(r)), `download_file by url: ${JSON.stringify(r)}`);
    check(content("report (1).txt") === "report.txt body" && content("report.txt") === "report.txt body", "download_file must not overwrite a file");
    r = await command("Bob", "download_file", { ref: await refOf("Download report") });
    check(r.ok && /report \(2\)\.txt · complete/.test(textOf(r)), `download_file by ref: ${JSON.stringify(r)}`);
    r = await command("Bob", "download_file", { url: "/files/rel.txt" });
    check(r.ok && content("rel.txt") === "rel.txt body", `download_file by a relative address: ${JSON.stringify(r)}`);
    step("download_file: by address, by the ref of a link and by a relative address, without a save window and without overwriting");

    // a slow one: the answer says it goes on, and the file arrives
    r = await command("Bob", "download_file", { url: `${site}/files/slow.txt`, timeout_s: 1 });
    // Chrome answers "started" only once it has the start of the file, which the slow server holds back: either way the answer says it goes on.
    check(r.ok && /^(Still downloading after 1\.\d s: id \d+ · slow\.txt · in progress|Not started after 1 s: Chrome has not begun)/.test(textOf(r)) && /read downloads_list later/.test(textOf(r)), `a slow download: ${JSON.stringify(r)}`);
    await until("the slow download to end", async () => /slow\.txt · complete/.test(await listOf()), 20_000);
    check(content("slow.txt") === "x".repeat(2000), "the slow file is whole");

    // what only exists inside the page, and a site the person blocked (redirect included)
    r = await command("Bob", "download_file", { ref: await refOf("Blob link") });
    check(!r.ok && /blob: addresses are refused/.test(r.error), `a blob: link: ${JSON.stringify(r)}`);
    r = await command("Bob", "download_file", { url: "file:///etc/passwd" });
    check(!r.ok && /Only http\(s\) addresses/.test(r.error), `a file: address: ${JSON.stringify(r)}`);
    await sw.eval(`chrome.storage.local.set({ 'timon.agents.blocked': { '${PAY_HOST}': { agent: 'user', at: 'x' } } })`);
    r = await command("Bob", "download_file", { url: `http://${PAY_HOST}:${paySite.address().port}/secret.txt` });
    check(!r.ok && new RegExp(`blocked ${PAY_HOST}`).test(r.error), `a blocked site: ${JSON.stringify(r)}`);
    r = await command("Bob", "download_file", { url: `${site}/files/go` });
    check(!r.ok && new RegExp(`blocked ${PAY_HOST}`).test(r.error), `a redirect to a blocked site: ${JSON.stringify(r)}`);
    await until("the file of the blocked site to be removed", async () => !names().includes("secret.txt"), 10_000);
    check(!(await listOf()).includes("secret.txt"), "the discarded download is still listed");
    await sw.eval("chrome.storage.local.set({ 'timon.agents.blocked': {} })");
    step("download_file refuses blob:, file: and blocked sites, and removes the file a redirect led to");
  }

  // 7g. feeds: get_page_text reads a timeline drawn by script after the load as a list of posts, and a plain article as before
  {
    r = await command("Bob", "navigate", { url: `${site}/feed` });
    check(r.ok, `navigate to the feed page: ${JSON.stringify(r)}`);
    r = await command("Bob", "get_page_text");
    const feed = textOf(r);
    check(r.ok && feed.includes("Search: engines"), `the text around the posts must be kept: ${feed}`);
    for (const [n, who, when, link, body] of [[1, "Ada Lovelace @ada", "2026-11-15T10:00:00.000Z", "/ada/status/11", "First post about engines"], [2, "Bob Babbage @bob", "2026-11-15T11:30:00.000Z", "/bob/status/12", "Second post, with an inner link"], [4, "Dan @dan", "2026-11-16T09:00:00.000Z", "/dan/status/14", "Fourth post"]]) {
      check(feed.includes(`[${n}] ${who} · ${when}\n${site}${link}\n${body}`), `post ${n} must come with its author, date, link and text: ${feed}`);
    }
    check(feed.split("First post about engines").length === 2, `a post must appear once: ${feed}`);
    r = await command("Bob", "get_page_text", { max_items: 2 });
    check(r.ok && textOf(r).includes("[2] Bob Babbage") && !textOf(r).includes("[3]") && !textOf(r).includes("Third post") && /… 2 more posts not shown \(max_items is 2\)/.test(textOf(r)), `max_items: ${textOf(r)}`);
    r = await command("Bob", "navigate", { url: `${site}/post` });
    r = await command("Bob", "get_page_text");
    check(r.ok && /A single article\n\nIts first paragraph\.\n\nIts second paragraph\./.test(textOf(r)) && !textOf(r).includes("[1]") && !textOf(r).includes("Site header"), `a page with one article is read as before: ${textOf(r)}`);
    step("get_page_text: a timeline drawn after the load is a list of posts with author, date and link, max_items cuts it, and a single article is unchanged");
  }

  // 7h. console_messages, network_requests, network_request: a site's console and requests, with no credential in what the agent reads
  {
    const SECRET = DEBUG_SECRET;
    const noSecret = (what, text) => check(!text.includes(SECRET) && !text.includes("7c1d9a"), `${what} leaks a credential: ${text}`);
    const idOf = (list, needle) => list.split("\n").find((l) => /^r\d+ /.test(l) && l.includes(needle))?.split(" ")[0];
    r = await command("Bob", "navigate", { url: `${site}/post` });
    check(r.ok, `navigate before recording: ${JSON.stringify(r)}`);
    r = await command("Bob", "network_requests");
    fast(3000, "network_requests, which switches the network on, in the window behind Ada's");
    check(r.ok && /Recording of this tab's requests starts now/.test(textOf(r)), `the first call must say the recording starts: ${JSON.stringify(r)}`);
    r = await command("Bob", "navigate", { url: `${site}/debug` });
    check(r.ok, `navigate to the debug page: ${JSON.stringify(r)}`);
    const errors = await until("the page's console errors", async () => { const t = textOf(await command("Bob", "console_messages", { level: "error" })); return /uncaught in a timer/.test(t) && /nothing here|status of 404/.test(t) ? t : null; });
    fast(1500, "console_messages in the window behind Ada's");
    check(/error console\.error \S+\/debug:\d+ — E2E console error: the widget failed/.test(errors), `console.error with its source and line: ${errors}`);
    check(/error exception \S+\/debug:\d+ — Error: E2E uncaught in a timer/.test(errors), `the uncaught exception: ${errors}`);
    check(/error network .*404/.test(errors), `the browser's own report of the 404: ${errors}`);
    check(/error \w+ .*(CORS|Access-Control|ERR_FAILED)/i.test(errors), `the CORS refusal of the other site: ${errors}`);
    noSecret("console_messages (errors)", errors);
    const everything = textOf(await command("Bob", "console_messages"));
    check(/info console\.log .* — calling the API with Authorization: Bearer \[hidden\]/.test(everything), `a log line is kept, its credential hidden: ${everything}`);
    noSecret("console_messages", everything);
    check(!/console\.log/.test(textOf(await command("Bob", "console_messages", { level: "error" }))), "level error must leave the logs out");
    r = await command("Bob", "console_messages", { clear: true, max: 1 });
    check(r.ok && /the list is cleared/.test(textOf(r)), `clear: ${JSON.stringify(r)}`);
    check(/No console message/.test(textOf(await command("Bob", "console_messages"))), "the console must be empty after clear");

    const list = await until("the debug page's requests", async () => { const t = textOf(await command("Bob", "network_requests")); return /api\/secure/.test(t) && /api\/ok/.test(t) && /api\/missing/.test(t) && /secret\.txt/.test(t) && !/ pending /.test(t) ? t : null; });
    check(/^r\d+ GET 200 document .*\/debug$/m.test(list), `the page's own request: ${list}`);
    check(/^r\d+ GET 404 fetch .*\/api\/missing$/m.test(list), `the 404: ${list}`);
    check(/^r\d+ GET 200 fetch .*\/api\/ok$/m.test(list), `the success: ${list}`);
    check(/^r\d+ POST 200 fetch .*\/api\/secure\?token=\[hidden\]&page=2$/m.test(list), `the secret in the address must be hidden: ${list}`);
    check(/^r\d+ GET FAILED fetch .*secret\.txt — net::ERR_FAILED/m.test(list), `the request a site refused: ${list}`);
    noSecret("network_requests", list);
    check(debugSeen.some((h) => h.path === "/api/secure" && h.auth === `Bearer ${SECRET}` && h.key === SECRET && h.url.includes(`token=${SECRET}`)), "the page really did send the credentials");
    const failedOnly = textOf(await command("Bob", "network_requests", { failed_only: true }));
    check(/api\/missing/.test(failedOnly) && /secret\.txt/.test(failedOnly) && !/api\/ok/.test(failedOnly), `failed_only: ${failedOnly}`);
    const fetches = textOf(await command("Bob", "network_requests", { type: "fetch", filter: "/api/" }));
    check(/3 requests/.test(fetches) && !/ document /.test(fetches), `type and filter: ${fetches}`);

    const secureId = idOf(list, "/api/secure");
    r = await command("Bob", "network_request", { id: secureId });
    const detail = textOf(r);
    check(r.ok && /authorization: \[hidden\]/.test(detail) && /x-api-key: \[hidden\]/.test(detail) && !/sid=/.test(detail) && /content-type: application\/json/.test(detail), `headers: ${detail}`);
    check(/status: 200 OK · type: fetch \(application\/json\)/.test(detail) && /request body:\n\{"note":"hello","client_secret":"\[hidden\]"\}/.test(detail), `status and request body: ${detail}`);
    noSecret("network_request", detail);
    r = await command("Bob", "network_request", { id: secureId, body: true });
    check(!r.ok && /Response bodies are switched off/.test(r.error), `a body with the JavaScript switch off: ${JSON.stringify(r)}`);
    await sw.eval("chrome.storage.local.set({ 'timon.agents.javascript': true })");
    r = await command("Bob", "network_request", { id: secureId, body: true });
    check(r.ok && /response body:\n\{"name":"ada","access_token":"\[hidden\]"\}/.test(textOf(r)), `the body, text only, secrets hidden: ${JSON.stringify(r)}`);
    noSecret("network_request body", textOf(r));
    r = await command("Bob", "network_request", { id: idOf(list, "/api/ok"), body: true });
    check(r.ok && /response body:\n\{"ok":true,"items":\[1,2,3\]\}/.test(textOf(r)), `a body with nothing to hide: ${JSON.stringify(r)}`);
    await sw.eval("chrome.storage.local.set({ 'timon.agents.javascript': false })");
    await until("the javascript switch off again", () => presences.at(-1)?.javascript === false);
    check(!(await command("Bob", "network_request", { id: "r99999" })).ok, "an id that is not in the list must be an error");

    // a page with a password field: what it sends is not shown at all
    r = await command("Bob", "navigate", { url: `${site}/debug?pw=1` });
    const second = await until("the second load's requests", async () => { const t = textOf(await command("Bob", "network_requests", { filter: "/api/secure" })); return (t.match(/^r\d+ POST 200/gm) ?? []).length === 2 ? t : null; });
    const pwId = second.split("\n").find((l) => /^r\d+ POST/.test(l)).split(" ")[0];
    r = await command("Bob", "network_request", { id: pwId });
    check(r.ok && /request body: \[hidden\] \(the page has a password field\)/.test(textOf(r)) && !/hello/.test(textOf(r)), `a page with a password field: ${textOf(r)}`);
    noSecret("network_request on a page with a password field", textOf(r));
    // another agent never reads Bob's console or requests
    check(/No console message|^https?:\S+\n/.test(textOf(await command("Ada", "console_messages")).split("\n").slice(0, 2).join("\n")) && !/E2E console error/.test(textOf(await command("Ada", "console_messages"))), "another agent saw Bob's console");
    r = await command("Ada", "network_requests");
    check(r.ok && !/api\/secure/.test(textOf(r)) && /starts now/.test(textOf(r)), `another agent's own tab starts its own recording: ${textOf(r)}`);
    step("console_messages and network_requests: errors, exceptions, CORS and 404 with their source, requests with status, type and size; Authorization, cookies, ?token= and secrets in a body never appear; bodies need the JavaScript switch; a password field hides what the page sent");
  }

  // A page dialog takes the focus of its window to Chrome: give it back to Ada's, so the side panel the later steps open
  // does not land in Bob's window (which a later step closes).
  {
    const adaTab = Number(textOf(await command("Ada", "tabs_context")).match(/tabId=(\d+)/)?.[1]);
    if (adaTab) await sw.eval(`chrome.tabs.get(${adaTab}).then((t) => chrome.windows.update(t.windowId, { focused: true }))`);
  }

  // 8. javascript_exec: its own switch, isolated world
  r = await command("Ada", "javascript_exec", { code: "document.title" });
  check(!r.ok && /switched off/.test(r.error), `javascript_exec must be off by default: ${JSON.stringify(r)}`);
  await sw.eval("chrome.storage.local.set({ 'timon.agents.javascript': true })");
  await until("the javascript switch in presence", () => presences.at(-1)?.javascript === true);
  r = await command("Ada", "javascript_exec", { code: "document.querySelectorAll('button').length + (typeof window.pageGlobal)" });
  check(r.ok, `javascript_exec: ${JSON.stringify(r)}`);
  step(`javascript_exec refused by default, then works once switched on: ${textOf(r).replaceAll("\n", " ")}`);

  // 9. blocked sites, subdomains included
  await sw.eval("chrome.storage.local.set({ 'timon.agents.blocked': { 'localhost': { agent: 'user', at: 'x' } } })");
  r = await command("Ada", "tabs_create", { url: "http://sub.localhost:1/" });
  check(!r.ok && /blocked sub\.localhost/.test(r.error), `a subdomain of a blocked site: ${JSON.stringify(r)}`);
  await sw.eval("chrome.storage.local.set({ 'timon.agents.blocked': {} })");
  step("a blocked site refuses its subdomains");

  // 10. ask before each new site: the window, and the 3 answers
  await sw.eval("chrome.storage.local.set({ 'timon.agents.ask': true })");
  await until("ask in presence", async () => true);
  const asking = command("Ada", "tabs_create", { url: "http://localhost:" + page.address().port + "/ask" });
  const approve = await until("the approval window", async () => (await targets()).find((t) => t.url.includes("/src/agents/approve.html")));
  const dlg = await attach(approve.webSocketDebuggerUrl);
  await until("approval buttons", () => dlg.eval("!!document.getElementById('always')?.textContent"));
  const texts = await dlg.eval("['always','once','deny'].map((i) => document.getElementById(i).textContent)");
  check(texts.every(Boolean), `approval labels: ${texts}`);
  if (out) await dlg.shot(join(out, "S-approve.png"), 480, 360);
  await dlg.eval("document.getElementById('once').click()");
  r = await asking;
  check(r.ok, `after "only this time": ${JSON.stringify(r)}`);
  step("the approval window asked, \"Only this time\" let the agent in");
  await sw.eval("chrome.storage.local.set({ 'timon.agents.ask': false })");

  // 11. the panel: settings and the control room, then the stop
  const panelTarget = await (await fetch(`${cdp}/json/new?${encodeURIComponent(`chrome-extension://${extId}/src/sidepanel.html`)}`, { method: "PUT" })).json();
  const panel = await attach(panelTarget.webSocketDebuggerUrl);
  await until("the panel", () => panel.eval("!!document.querySelector('#app')?.children.length"));
  await panel.eval(`(async () => { const { go } = await import('./views/router.js'); go('control'); })()`).catch(() => {});
  await until("the control room's running agents", () => panel.eval("document.body.innerText.includes('Ada')"), 20_000).catch(() => {});
  if (out) await panel.shot(join(out, "S-control.png"));
  const listed = await panel.eval("document.body.innerText");
  check(/Ada/.test(listed) && /Bob/.test(listed), `the control room does not list the running agents: ${listed.slice(0, 300)}`);
  step("the control room lists the autonomous agents that are working");
  await panel.eval(`(async () => { const { go } = await import('./views/router.js'); go('settings'); })()`).catch(() => {});
  await until("the settings section", () => panel.eval("!!document.getElementById('agents-settings')"));
  if (out) { await panel.eval("document.getElementById('agents-settings').scrollIntoView()"); await panel.shot(join(out, "S-settings.png"), 380, 900); }
  step("the settings section shows");
  r = await panel.eval("chrome.runtime.sendMessage({ type: 'agents-stop', agent: 'Bob' })");
  await until("Bob's window to close", async () => !textOf(await command("Bob", "tabs_context")).includes("tabId="));
  check((await sw.eval("chrome.tabGroups.query({}).then((g) => g.map((x) => x.title).sort())")).join() === "Timon · Ada", "stopping Bob must leave Ada alone");
  step("stop closes one agent's window and leaves the others");

  // 12. pause refuses, resume lets through
  await sw.eval("chrome.storage.local.set({ 'timon.agents.paused': true })");
  r = await command("Ada", "tabs_context");
  check(!r.ok && /paused/.test(r.error), `pause: ${JSON.stringify(r)}`);
  await sw.eval("chrome.storage.local.set({ 'timon.agents.paused': false })");
  step("pause refuses with an error, resuming lets agents through");

  // 12b. a request typed in a window's side panel is answered in THAT window: no new window, the person's tabs stay out of reach
  const personWin = await sw.eval(`chrome.windows.create({ url: ${JSON.stringify(`${site}/mine`)}, focused: false }).then((w) => ({ id: w.id, tab: w.tabs[0].id }))`);
  await until("the person's page", async () => (await sw.eval(`chrome.tabs.get(${personWin.tab}).then((t) => t.status)`)) === "complete");
  const windowsBeforePanel = await sw.eval("chrome.windows.getAll().then((w) => w.length)");
  r = await command("Cleo", "tabs_create", { url: `${site}/c` }, personWin.id);
  check(r.ok, `tabs_create from the panel: ${JSON.stringify(r)}`);
  check((await sw.eval("chrome.windows.getAll().then((w) => w.length)")) === windowsBeforePanel, "a window was opened for a request typed in the panel");
  const cleo = await sw.eval(`(async () => {
    const tabs = await chrome.tabs.query({ windowId: ${personWin.id} });
    const groups = await chrome.tabGroups.query({ windowId: ${personWin.id} });
    return { tabs: tabs.map((t) => ({ id: t.id, group: t.groupId, url: t.url, active: t.active })), groups: groups.map((g) => ({ id: g.id, title: g.title })) };
  })()`);
  const cleoTab = cleo.tabs.find((t) => t.url.endsWith("/c"));
  const mine = cleo.tabs.find((t) => t.id === personWin.tab);
  check(cleoTab?.active && cleo.groups.some((g) => g.title === "Timon · Cleo" && g.id === cleoTab.group), `the agent's tab is not in its group in the person's window: ${JSON.stringify(cleo)}`);
  check(mine && mine.group === -1, "the person's own tab was grouped");
  const ctx = textOf(await command("Cleo", "tabs_context", {}, personWin.id));
  check(ctx.includes("/c") && !ctx.includes("/mine"), `the agent sees the person's tab: ${ctx}`);
  r = await command("Cleo", "get_page_text", { tabId: personWin.tab }, personWin.id);
  check(!r.ok, "the agent read the person's tab");
  await panel.eval("chrome.runtime.sendMessage({ type: 'agents-stop', agent: 'Cleo' })");
  await until("Cleo's tab to close", async () => !(await sw.eval(`chrome.tabs.query({ windowId: ${personWin.id} }).then((t) => t.some((x) => x.url.endsWith('/c')))`)));
  check((await sw.eval(`chrome.tabs.query({ windowId: ${personWin.id} }).then((t) => t.map((x) => x.id))`)).join() === String(personWin.tab), "stopping the agent touched the person's window or tabs");
  step("a request typed in the panel opens the agent's tab in that window, grouped, with no new window; stop leaves the person's window alone");

  // 13. switching the mode off closes every agent's window
  await sw.eval("chrome.storage.local.set({ 'timon.agents.enabled': false })");
  await until("windows to close", async () => (await sw.eval("chrome.tabGroups.query({}).then((g) => g.length)")) === 0);
  step("switching the mode off closes the agents' windows");
} catch (err) {
  failed = true;
  console.error(`fail: ${err.message}`);
} finally {
  for (const fn of cleanups.reverse()) await fn().catch(() => {});
}
process.exit(failed ? 1 : 0);
