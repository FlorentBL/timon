// End-to-end check of the whole "connect Chrome" journey, the way the Timon app drives it (the same daemon routes, the person's
// session): two throwaway browsers, one profile each, NEITHER has the extension.
//   1. the list says both are "not installed";
//   2. "Add to this profile" (profile 1): the daemon opens THAT profile on the install page and waits; the extension is then added
//      (simulated: the browser restarts with it and its folder appears on disk) and the profile turns "connected" with no click;
//   3. the same for profile 2;
//   4. autonomous agents are on by default; the single switch can be turned off, and back on with the explicit consent, and both profiles apply it;
//   5. an agent acts in profile 2 (a window of its own opens there, not in profile 1);
//   6. an extension installed on its own finds Timon, asks to connect, and a person approves in one click.
// Screenshots (light and dark) go to $CAPTURE_DIR (default /tmp/timon-captures) as O-*.png.
//
// Usage:  CHROMIUM_BIN=/path/to/chrome-for-testing node extensions/chrome/e2e/onboarding.mjs
// CHROMIUM_NO_SANDBOX=1 adds --no-sandbox (throwaway profiles only). Never point it at a personal profile.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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


const captureDir = process.env.CAPTURE_DIR || "/tmp/timon-captures";
mkdirSync(captureDir, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "timon-onboarding-e2e-home-"));
const dirA = mkdtempSync(join(tmpdir(), "timon-onboarding-e2e-a-"));
const dirB = mkdtempSync(join(tmpdir(), "timon-onboarding-e2e-b-"));
const tools = mkdtempSync(join(tmpdir(), "timon-onboarding-e2e-tools-"));
cleanups.push(async () => { for (const d of [home, dirA, dirB, tools]) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); });
const portA = 9222 + Math.floor(Math.random() * 250);
const portB = portA + 300;
const cdp = { A: `http://127.0.0.1:${portA}`, B: `http://127.0.0.1:${portB}` };
const marker = { A: join(tools, "installed-a"), B: join(tools, "installed-b") };
const flags = [
  `--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
  "--no-first-run", "--no-default-browser-check", "--lang=en-US", "--headless=new", ...(process.env.CHROMIUM_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
];
// The daemon starts browsers through this launcher. Each browser gets its own debugging port, and loads the extension only once
// its "installed" marker exists: that is how "the person added the extension" is simulated.
const launcher = join(tools, "launcher.mjs");
writeFileSync(launcher, `#!${process.execPath}
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
const dirs = { ${JSON.stringify(dirA)}: [${portA}, ${JSON.stringify(marker.A)}], ${JSON.stringify(dirB)}: [${portB}, ${JSON.stringify(marker.B)}] };
let args = process.argv.slice(2);
const dir = args.find((a) => a.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length);
const [port, mark] = dirs[dir] ?? [0, ""];
args = args.filter((a) => !a.startsWith("--remote-debugging-port=") && (existsSync(mark) || !/^--(load-extension|disable-extensions-except)=/.test(a)));
args.push("--remote-debugging-port=" + port);
spawn(${JSON.stringify(bin)}, args, { stdio: "ignore", detached: true }).unref();
`);
chmodSync(launcher, 0o755);

const daemon = spawn(process.execPath, ["--import", "tsx", "tests/helpers/chrome-agents-witness.ts"], {
  cwd: orchestrator, stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env, TIMON_HOME: home, NODE_TEST_CONTEXT: "child-v8",
    TIMON_CHROME_USER_DATA_DIRS: `${dirA}:${dirB}`, TIMON_CHROME_LAUNCHER: launcher, TIMON_CHROME_LAUNCH_ARGS: JSON.stringify(flags),
  },
});
cleanups.push(() => stop(daemon));
let out = "", err = "";
daemon.stdout.on("data", (c) => { out += c; });
daemon.stderr.on("data", (c) => { err += c; });

const targets = async (which) => (await fetch(`${cdp[which]}/json/list`)).json();
async function closeBrowser(which) {
  const version = await (await fetch(`${cdp[which]}/json/version`)).json();
  const ws = await attach(version.webSocketDebuggerUrl);
  await ws.send("Browser.close").catch(() => {});
  await until("the browser to be gone", async () => { try { await fetch(`${cdp[which]}/json/version`); return false; } catch { return true; } }, 20_000);
}
const site = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Fixture</title><h1>Hello agent</h1>"); });
await new Promise((r) => site.listen(0, "127.0.0.1", r));
cleanups.push(async () => site.close());
const siteUrl = `http://127.0.0.1:${site.address().port}`;

/** Screenshot of a page in both schemes: O-<name>-light.png and O-<name>-dark.png. */
async function capture(page, name) {
  const ws = await attach(page.webSocketDebuggerUrl);
  await ws.send("Page.enable");
  await ws.send("Page.bringToFront").catch(() => {});
  await ws.send("Emulation.setDeviceMetricsOverride", { width: 460, height: 720, deviceScaleFactor: 2, mobile: false });
  for (const scheme of ["light", "dark"]) {
    await ws.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(300);
    const shot = await ws.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(captureDir, `O-${name}-${scheme}.png`), Buffer.from(shot.data, "base64"));
  }
}

let failed = false;
try {
  const ready = JSON.parse(await until("the witness daemon", () => { check(daemon.exitCode === null, `witness exited: ${err.slice(0, 600)}`); return out.split("\n").find((l) => l.startsWith("{")); }, 60_000));
  const base = `http://127.0.0.1:${ready.port}`;
  step(`witness daemon on ${base}`);
  writeFileSync(join(dirA, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "First" } } } }));
  writeFileSync(join(dirB, "Local State"), JSON.stringify({ profile: { info_cache: { "Profile 2": { name: "Second" } } } }));
  const person = { cookie: `timon_session=${encodeURIComponent(ready.cookie)}`, "content-type": "application/json" };
  const api = async (method, path, body) => {
    const res = await fetch(`${base}/api/chrome-extension${path}`, { method, headers: person, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const profiles = async () => (await api("GET", "/profiles")).json.profiles;
  const rowOf = async (name) => (await profiles()).find((p) => p.name === name);

  const mcp = spawn(process.execPath, [join(orchestrator, "bin", "chrome-mcp.mjs")], {
    stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, TIMON_ORCH_URL: base, TIMON_API_TOKEN: ready.missionToken, TIMON_AGENT: "e2e-agent" },
  });
  cleanups.push(() => stop(mcp));
  const replies = new Map();
  let buffered = "";
  mcp.stdout.on("data", (c) => {
    buffered += c;
    for (let nl = buffered.indexOf("\n"); nl >= 0; nl = buffered.indexOf("\n")) {
      const msg = JSON.parse(buffered.slice(0, nl));
      buffered = buffered.slice(nl + 1);
      replies.get(msg.id)?.(msg);
    }
  });
  let rpcId = 0;
  const rpc = (method, params = {}) => new Promise((res, rej) => {
    rpcId += 1;
    replies.set(rpcId, res);
    setTimeout(() => rej(new Error(`${method} got no answer in 100 s`)), 100_000).unref();
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params })}\n`);
  });
  const tool = async (name, args = {}) => {
    const { result, error } = await rpc("tools/call", { name, arguments: args });
    if (error) return { error: true, text: error.message };
    return { error: result.isError === true, text: result.content.map((c) => c.text ?? `[${c.type}]`).join("\n") };
  };
  await rpc("initialize", { protocolVersion: "2025-06-18" });

  // 1. Nothing is installed anywhere.
  const first = await profiles();
  check(first.length === 2 && first.every((p) => p.state === "not_installed"), `both profiles must be "not installed": ${JSON.stringify(first)}`);
  check(!JSON.stringify((await api("GET", "/profiles")).json.install).includes("chromewebstore"), "no store id yet: the provisional help page");
  step("the list shows both profiles as not installed (no store id yet: the provisional help page)");

  // 2 and 3. "Add to this profile", one profile after the other.
  const extId = "ilpelimkemhnfbmplblingkmhjencclf";
  for (const [which, name, dir, label] of [["A", "First", dirA, "Default"], ["B", "Second", dirB, "Profile 2"]]) {
    const row = await rowOf(name);
    const added = await api("POST", "/profiles/add", { id: row.id });
    check(added.status === 202 && added.json.started === true, `add ${name}: ${added.status}`);
    const page = await until(`the install page in ${name}`, async () => (await targets(which)).find((t) => t.type === "page" && t.url.includes("/pages/install")), 40_000);
    check((await targets(which === "A" ? "A" : "B")).length > 0 && page.url.startsWith(base), "the install page is served by the daemon, in the chosen profile");
    check((await rowOf(name)).adding === true, "the screen shows the profile is waiting");
    if (which === "A") await capture(page, "install-help");
    const reader = await attach(page.webSocketDebuggerUrl);
    const text = await until("the help page text", async () => { const t = await reader.eval("document.body.innerText"); return /Provisional/.test(t) && t; }, 15_000);
    check(/Developer mode/.test(text), `the help page is clearly provisional: ${text}`);
    step(`"Add to this profile" opened the install page in ${name}, marked provisional, and the row waits`);
    // The person adds the extension: the browser restarts with it, its folder appears in the profile.
    await closeBrowser(which);
    mkdirSync(join(dir, label, "Extensions", extId, "1.0"), { recursive: true });
    writeFileSync(join(dir, label, "Extensions", extId, "1.0", "manifest.json"), "{}");
    writeFileSync(marker[which], "");
    await until(`${name} to be connected, with no click`, async () => (await rowOf(name)).state === "connected", 90_000);
    check((await rowOf(name)).adding === false, "no longer waiting");
    step(`the extension appeared in ${name}: paired by itself, the row is "connected"`);
  }

  // 4. One switch. On by default; switching it off, then on again, needs the explicit consent; both profiles apply it.
  await until("both profiles to be on by default", async () => (await profiles()).every((p) => p.autonomy === true), 120_000);
  step("autonomous agents are on by default in both profiles");
  const off = await api("PUT", "/autonomy", { enabled: false });
  check(off.status === 200 && off.json.enabled === false, `switch off: ${JSON.stringify(off)}`);
  // The extensions read the shared settings on their next 30-second tick.
  await until("both profiles to apply the switch off", async () => (await profiles()).every((p) => p.autonomy === false), 120_000);
  const refused = await tool("switch_profile", { profile: "Second" });
  const attempt = await tool("tabs_create", { url: `${siteUrl}/` });
  check(attempt.error && /switched off/.test(attempt.text), `the agent is refused while it is off: ${attempt.text}`);
  const consentless = await api("PUT", "/autonomy", { enabled: true });
  check(consentless.status === 400 && consentless.json.code === "consent_required", `no consent, no switch: ${JSON.stringify(consentless)}`);
  const on = await api("PUT", "/autonomy", { enabled: true, consent: true });
  check(on.status === 200 && on.json.enabled === true && typeof on.json.consented_at === "number", `switch on: ${JSON.stringify(on)}`);
  await until("both profiles to apply the switch", async () => (await profiles()).every((p) => p.autonomy === true), 120_000);
  step("one switch, one consent: both profiles apply autonomous agents");
  void refused;

  // 5. An agent acts in profile 2.
  const switched = await tool("switch_profile", { profile: "Second" });
  check(!switched.error && /Now using/.test(switched.text), `switch_profile: ${switched.text}`);
  const created = await tool("tabs_create", { url: `${siteUrl}/` });
  check(!created.error && /Created tab/.test(created.text), `tabs_create: ${created.text}`);
  const inB = await until("the agent's tab in profile 2", async () => (await targets("B")).find((t) => t.type === "page" && t.url.startsWith(siteUrl)), 30_000);
  check(inB, "the page opened in profile 2");
  check(!(await targets("A")).some((t) => t.url.startsWith(siteUrl)), "and not in profile 1");
  step("an agent worked in profile 2: its own window opened there, not in profile 1");

  // 6. An extension installed on its own: it finds Timon and connects in one click, approved in the app.
  const swB = await attach((await targets("B")).find((t) => t.type === "service_worker" && t.url.endsWith("/src/background.js")).webSocketDebuggerUrl);
  await swB.eval("chrome.storage.local.remove('timon.connection')");
  await swB.eval(`chrome.tabs.create({ url: chrome.runtime.getURL('src/sidepanel.html') })`);
  const panel = await until("the welcome screen", async () => (await targets("B")).find((t) => t.url.endsWith("/src/sidepanel.html")), 20_000);
  const pageB = await attach(panel.webSocketDebuggerUrl);
  await until("the welcome screen to be drawn", () => pageB.eval("!!document.getElementById('setup-find')"), 20_000);
  check(await pageB.eval("document.getElementById('setup-advanced').open === false"), "the address and the code are folded away");
  check(!(await pageB.eval("document.body.innerText")).includes("One-time code") || await pageB.eval("!document.getElementById('code').offsetParent"), "no code to type on the welcome screen");
  // This machine may run another Timon on the default ports: the address field, in Advanced, points the search at the witness.
  await pageB.eval(`(() => { const a = document.getElementById('addr'); a.value = ${JSON.stringify(base)}; a.dispatchEvent(new Event('change')); })()`);
  await until("Timon to be found", () => pageB.eval("!!document.getElementById('welcome-connect')"), 20_000);
  await capture(panel, "welcome");
  await pageB.eval("document.getElementById('welcome-connect').click()");
  const request = await until("the pairing request", async () => (await api("GET", "/pair-requests")).json.requests?.[0], 20_000);
  const decided = await api("POST", `/pair-requests/${request.id}`, { decision: "allow" });
  check(decided.status === 200, `approve: ${decided.status}`);
  await until("the panel to leave the welcome screen", () => pageB.eval("!document.getElementById('setup-find')"), 30_000);
  step("a lone extension found Timon, asked, a person approved with one click, and it is connected");
} catch (e) {
  failed = true;
  console.error(`fail: ${e.message}`);
} finally {
  await closeBrowser("A").catch(() => {});
  await closeBrowser("B").catch(() => {});
  for (const fn of cleanups.reverse()) await fn().catch(() => {});
}
process.exit(failed ? 1 : 0);
