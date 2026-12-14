// End-to-end check of the welcome screen of an extension installed on its own, in a real (throwaway) browser, for the case that
// was reported: Timon does not run on a default port. The browser reaches loopback through a tiny local proxy (the
// "<-loopback>" bypass rule makes Chrome send 127.0.0.1 requests to it) that plays the computer's ports: with nothing mapped the
// welcome says Timon was not found and opens the address and code fields; with the witness daemon mapped to port 3015 (a port
// the extension scans, but not a default) it finds Timon by itself ("Timon found at 127.0.0.1:3015"). Then: a wrong code is
// refused with its own message, a wrong port is told where Timon really is, and the right code pairs. This lets the test run on
// a machine where the real Timon already holds 3000/3010/3100: nothing real is probed, nothing real is touched.
// Screenshots go to $E2E_CAPTURE_DIR (or $CAPTURE_DIR, default /tmp/timon-captures) as D-*.png.
//
// Usage:  CHROMIUM_BIN=/path/to/chrome-for-testing node extensions/chrome/e2e/pair-discovery.mjs
// CHROMIUM_NO_SANDBOX=1 adds --no-sandbox (throwaway profile only). Never point it at a personal profile.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { englishExtension } from "./present.mjs";

const bin = process.env.CHROMIUM_BIN;
if (!bin) { console.log("skipped: set CHROMIUM_BIN to a Chromium / Chrome for Testing binary"); process.exit(0); }
const extension = resolve(import.meta.dirname, "..");
const orchestrator = resolve(extension, "..", "..", "orchestrator");
if (!existsSync(join(orchestrator, "node_modules", "tsx"))) { console.log("skipped: needs the orchestrator's node_modules (tsx)"); process.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanups = [];
const step = (msg) => console.log(`ok: ${msg}`);
const check = (cond, msg) => { if (!cond) throw new Error(msg); };
async function until(what, fn, ms = 30_000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(250);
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
  };
}


const captureDir = process.env.E2E_CAPTURE_DIR || process.env.CAPTURE_DIR || "/tmp/timon-captures";
mkdirSync(captureDir, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "timon-discovery-e2e-home-"));
const profile = mkdtempSync(join(tmpdir(), "timon-discovery-e2e-profile-"));
cleanups.push(async () => { for (const d of [home, profile]) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); });

// The computer's loopback ports, as the browser sees them: a port in `mapped` forwards to the witness, any other is closed.
const mapped = new Map();
const seen = [];
const proxy = createServer((req, res) => {
  let url;
  try { url = new URL(req.url); } catch { res.statusCode = 400; return res.end(); }
  seen.push(url.port);
  const target = mapped.get(Number(url.port || 80));
  // A closed port: the connection dies, as a refused connection does (fetch then throws, which is what "unreachable" means).
  if (!target) return req.socket.destroy();
  const up = httpRequest({ host: "127.0.0.1", port: target, path: url.pathname + url.search, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${target}` } }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
  up.on("error", () => { res.statusCode = 502; res.end(); });
  req.pipe(up);
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
cleanups.push(async () => proxy.closeAllConnections?.(), async () => proxy.close());

// English whatever the machine's language (Chrome for Testing on macOS follows the system language), so the messages can be matched.
const loaded = englishExtension(extension);
if (loaded !== extension) cleanups.push(async () => rmSync(loaded, { recursive: true, force: true }));
const port = 9222 + Math.floor(Math.random() * 500);
const cdp = `http://127.0.0.1:${port}`;
const chromeFlags = [
  `--remote-debugging-port=${port}`, `--load-extension=${loaded}`, `--disable-extensions-except=${loaded}`,
  `--proxy-server=http://127.0.0.1:${proxy.address().port}`, "--proxy-bypass-list=<-loopback>",
  "--no-first-run", "--no-default-browser-check", "--headless=new", ...(process.env.CHROMIUM_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
];

const daemon = spawn(process.execPath, ["--import", "tsx", "tests/helpers/chrome-agents-witness.ts"], {
  cwd: orchestrator, stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, TIMON_HOME: home, NODE_TEST_CONTEXT: "child-v8" },
});
cleanups.push(() => stop(daemon));
let out = "", err = "";
daemon.stdout.on("data", (c) => { out += c; });
daemon.stderr.on("data", (c) => { err += c; });
const targets = async () => (await fetch(`${cdp}/json/list`)).json();
const newTab = async (url) => attach((await (await fetch(`${cdp}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json()).webSocketDebuggerUrl);
async function closeBrowser() {
  const version = await (await fetch(`${cdp}/json/version`)).json();
  const ws = await attach(version.webSocketDebuggerUrl);
  await ws.send("Browser.close").catch(() => {});
}

let failed = false;
try {
  const ready = JSON.parse(await until("the witness daemon", () => { check(daemon.exitCode === null, `witness exited: ${err.slice(0, 600)}`); return out.split("\n").find((l) => l.startsWith("{")); }, 60_000));
  const codeRes = await fetch(`http://127.0.0.1:${ready.port}/api/chrome-extension/codes`, { method: "POST", headers: { "content-type": "application/json", cookie: `timon_session=${encodeURIComponent(ready.cookie)}` }, body: "{}" });
  check(codeRes.status === 201, `pairing code: ${codeRes.status}`);
  ready.code = (await codeRes.json()).code;
  const FOUND_PORT = 3015;
  step(`witness daemon on 127.0.0.1:${ready.port}; the browser will see it as port ${FOUND_PORT}`);
  const browser = spawn(bin, [`--user-data-dir=${profile}`, ...chromeFlags, "about:blank"], { stdio: "ignore" });
  cleanups.push(() => stop(browser));
  const worker = await until("the service worker", async () => (await targets()).find((t) => t.type === "service_worker" && t.url.endsWith("/src/background.js")));
  const extId = new URL(worker.url).host;
  const sw = await attach(worker.webSocketDebuggerUrl);
  const stored = () => sw.eval("chrome.storage.local.get('timon.connection').then((r) => r['timon.connection'] ?? null)");
  const shot = async (page, name) => {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 380, height: 760, deviceScaleFactor: 2, mobile: false });
    const o = await page.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(captureDir, name), Buffer.from(o.data, "base64"));
  };
  const text = (page, sel) => page.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);

  // 1. Nothing listens: a clear message, the address and code fields open.
  const panel = await newTab(`chrome-extension://${extId}/src/sidepanel.html`);
  await until("the not-found message", async () => /not found/i.test(await text(panel, "#setup-find")), 30_000).catch(async (e) => { throw new Error(`${e.message}; find="${await text(panel, "#setup-find")}"; proxy saw ${seen.join(",")}`); });
  check(await panel.eval("document.getElementById('setup-advanced').open === true"), "address and code must be open when nothing is found");
  check(await panel.eval("!!document.getElementById('addr') && !!document.getElementById('code') && !!document.getElementById('welcome-retry')"), "address, code and retry must be there");
  await shot(panel, "D-1-not-found.png");
  step(`nothing found: "${(await text(panel, "#setup-find")).split("\n")[0]}", address and code fields open`);

  // 2. Timon appears on a non-default port: one retry finds it, by itself.
  mapped.set(FOUND_PORT, ready.port);
  await panel.eval("document.getElementById('welcome-retry').click()");
  await until("Timon found", async () => (await text(panel, "#setup-find")).includes(`Timon found at 127.0.0.1:${FOUND_PORT}`), 30_000);
  check((await panel.eval("document.getElementById('addr').value")) === `http://127.0.0.1:${FOUND_PORT}`, "the address field must show where Timon is");
  check(await panel.eval("!!document.getElementById('welcome-connect')"), "a one-click connect button must be offered");
  await shot(panel, "D-2-found.png");
  step(`found by itself: "Timon found at 127.0.0.1:${FOUND_PORT}", one-click button offered, address field filled`);

  // 3. A wrong port with a code: the message says where Timon really is.
  await panel.eval(`(() => { document.getElementById('setup-advanced').open = true; document.getElementById('addr').value = 'http://127.0.0.1:3000'; document.getElementById('code').value = ${JSON.stringify(ready.code)}; document.querySelector('form').requestSubmit(); })()`);
  await until("the wrong-address message", async () => /127\.0\.0\.1:3015/.test(await text(panel, ".notice, [role=alert]")), 30_000);
  const wrong = await text(panel, ".notice, [role=alert]");
  await shot(panel, "D-3-wrong-port.png");
  check((await stored()) === null, "nothing may be stored after a wrong port");
  step(`wrong port: "${wrong.slice(0, 90)}…"`);

  // 4. The right address, a wrong code: a precise refusal.
  await until("the form again", () => panel.eval("!!document.getElementById('code')"));
  await panel.eval(`(() => { document.getElementById('setup-advanced').open = true; document.getElementById('addr').value = 'http://127.0.0.1:${FOUND_PORT}'; document.getElementById('code').value = 'WRONG-CODE'; document.querySelector('form').requestSubmit(); })()`);
  await until("the refused-code message", async () => /refused this code/i.test(await text(panel, ".notice, [role=alert]")), 30_000);
  await shot(panel, "D-4-code-refused.png");
  check((await stored()) === null, "nothing may be stored after a refused code");
  step(`wrong code: "${(await text(panel, ".notice, [role=alert]")).slice(0, 80)}…", nothing stored`);

  // 5. The right code at the found address pairs.
  await until("the form again", () => panel.eval("!!document.getElementById('code')"));
  await panel.eval(`(() => { document.getElementById('setup-advanced').open = true; document.getElementById('addr').value = 'http://127.0.0.1:${FOUND_PORT}'; document.getElementById('code').value = ${JSON.stringify(ready.code)}; document.querySelector('form').requestSubmit(); })()`);
  await until("the panel to leave the setup view", () => panel.eval("!document.getElementById('addr')"), 30_000);
  check((await stored())?.baseUrl === `http://127.0.0.1:${FOUND_PORT}`, "the connection must point at the found address");
  step("right code at the found address: paired, the panel left the setup view");
} catch (e) {
  failed = true;
  console.error(`fail: ${e.message}`);
} finally {
  await closeBrowser().catch(() => {});
  for (const fn of cleanups.reverse()) await fn().catch(() => {});
}
process.exit(failed ? 1 : 0);
