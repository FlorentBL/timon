// Photographs the Timon APP's Settings › Chrome extension screen (the connect screen: every browser profile with its state, "Add to
// this profile", "Add to all my profiles", the one switch for the agents, the remote connections, "Advanced" folded), light and dark,
// in English, at 1440×900 at scale 2. DEMO DATA ONLY: a demo daemon (orchestrator/tests/helpers/chrome-profiles-seed.ts, preloaded into the real daemon) serves
// fictional browsers and profiles through the daemon's profile-host test seam; a Next dev server of the app runs against it, with a
// throwaway TIMON_HOME and free ports. Nothing real is read: no personal profile, no e-mail address, no browser of this computer.
// Everything started here is stopped and deleted at the end (also on failure).
//
// Usage:  CHROMIUM_BIN=/path/to/chrome-for-testing CHROMIUM_NO_SANDBOX=1 node extensions/chrome/e2e/capture-app-settings.mjs <out-dir>
// Writes <out-dir>/39-app-chrome-extension-{dark,light}.png and, when the page scrolls, 40-app-chrome-extension-lower-{dark,light}.png.
// Needs the app's and the orchestrator's node_modules (no npm install is run). Env: SETTINGS_PARAM overrides the `?settings=` value.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const bin = process.env.CHROMIUM_BIN;
if (!bin) { console.log("skipped: set CHROMIUM_BIN to a Chromium / Chrome for Testing binary"); process.exit(0); }
const out = resolve(process.argv[2] ?? join(tmpdir(), "timon-captures", "present"));
const root = resolve(import.meta.dirname, "..", "..", "..");
const orchestrator = join(root, "orchestrator");
const app = join(root, "app");
for (const dir of [orchestrator, app]) if (!existsSync(join(dir, "node_modules"))) { console.log(`skipped: needs ${dir}/node_modules`); process.exit(0); }
const SETTINGS = process.env.SETTINGS_PARAM ?? "plugins/@timon/chrome-extension";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanups = [];
const problems = []; // what the page threw or logged as an error, shown when a run fails
async function until(what, fn, ms = 60_000) {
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
const freePort = () => new Promise((res, rej) => {
  const s = createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); });
});
function lines(child) {
  const box = { out: "", err: "" };
  child.stdout.on("data", (d) => { box.out += d; });
  child.stderr.on("data", (d) => { box.err += d; });
  return box;
}
async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("devtools socket failed")); });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.method === "Runtime.exceptionThrown") problems.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type !== "log") problems.push(msg.params.type + ": " + msg.params.args.map((a) => a.value ?? a.description).join(" "));
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") problems.push(`${msg.params.entry.text} ${msg.params.entry.url ?? ""}`);
    if (msg.method === "Network.loadingFailed") problems.push(`load failed: ${msg.params.errorText} ${msg.params.blockedReason ?? ""} ${msg.params.type}`);
    if (msg.method === "Network.responseReceived" && msg.params.response.status >= 400) problems.push(`HTTP ${msg.params.response.status} ${msg.params.response.url}`);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    id += 1;
    pending.set(id, { resolve: res, reject: rej });
    setTimeout(() => rej(new Error(`${method} got no answer`)), 60_000).unref();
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

const scratch = mkdtempSync(join(tmpdir(), "timon-app-capture-"));
cleanups.push(async () => rmSync(scratch, { recursive: true, force: true }));
try {
  const home = join(scratch, "home");
  const profile = join(scratch, "chrome");
  mkdirSync(home, { recursive: true });
  // No config file means "first run" to the app, which then sends everyone to the onboarding.
  writeFileSync(join(home, "timon.config.json"), JSON.stringify({ version: 1 }));

  // The real daemon, on the loopback only, with a fictional set of profiles injected before it boots (and a HOME with no browser in it).
  const daemonPort = await freePort();
  const fakeHome = join(scratch, "user-home");
  mkdirSync(fakeHome, { recursive: true });
  const daemon = spawn(process.execPath, ["--import", "tsx", "--import", join(orchestrator, "tests", "helpers", "chrome-profiles-seed.ts"), "src/index.ts"], {
    cwd: orchestrator, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, TIMON_HOME: home, PORT: String(daemonPort), NODE_ENV: "development", TIMON_RESOURCE_GUARD_ENABLED: "0" },
  });
  cleanups.push(() => stop(daemon));
  const daemonOut = lines(daemon);
  const ready = await until("the demo daemon", () => daemonOut.out.split("\n").find((l) => l.includes('{"ready"')), 180_000)
    .catch((e) => { console.log(daemonOut.out.slice(-1500), daemonOut.err.slice(-1500)); throw e; });
    const witness = { port: daemonPort, ...JSON.parse(ready.slice(ready.indexOf('{"ready"'))) };
  console.log(`demo daemon on ${witness.port}`);

  // The app (Next dev server) against it. Its locale files are generated first, as `npm run dev` does.
  const built = spawn(process.execPath, ["scripts/build-locales.mjs"], { cwd: app, stdio: "ignore" });
  await new Promise((r) => built.once("exit", r));
  const appPort = await freePort();
  // The app runs as a production build: the dev server never hydrated the page in a headless run. The build goes to app/.next
  // (a hidden folder git ignores) and is deleted at the end if this run made it.
  const builtHere = !existsSync(join(app, ".next", "BUILD_ID"));
  if (builtHere) {
    console.log("building the app (a few minutes)");
    const build = spawn(join(app, "node_modules", ".bin", "next"), ["build", "--webpack"], { cwd: app, stdio: "ignore", env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" } });
    cleanups.push(() => stop(build));
    if ((await new Promise((r) => build.once("exit", r))) !== 0) throw new Error("the app build failed");
  }
  if (builtHere) cleanups.push(async () => rmSync(join(app, ".next"), { recursive: true, force: true }));
  const web = spawn(join(app, "node_modules", ".bin", "tsx"), ["--require", "./scripts/production-env.cjs", "src/server.ts"], {
    cwd: app, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "production", PORT: String(appPort), HOSTNAME_BIND: "127.0.0.1", TIMON_HOME: home, TIMON_DAEMON_TOKEN: readFileSync(join(home, "daemon-token"), "utf8").trim(), ORCHESTRATOR_URL: `http://127.0.0.1:${witness.port}`, NEXT_TELEMETRY_DISABLED: "1" },
  });
  cleanups.push(() => stop(web));
  const webOut = lines(web);
  const origin = `http://localhost:${appPort}`;
  await until("the app", async () => (await fetch(`${origin}/api/ui/chrome-extension/profiles`)).status > 0, 120_000);
  console.log(`app on ${appPort}`);

  // A throwaway Chrome for Testing (never a personal profile).
  const cdpPort = await freePort();
  const browser = spawn(bin, [
    `--user-data-dir=${profile}`, `--remote-debugging-port=${cdpPort}`, "--no-first-run", "--no-default-browser-check", "--headless=new",
    "--lang=en-US", "--hide-scrollbars", ...(process.env.CHROMIUM_NO_SANDBOX === "1" ? ["--no-sandbox"] : []), "about:blank",
  ], { stdio: "ignore" });
  cleanups.push(() => stop(browser));
  const cdp = `http://127.0.0.1:${cdpPort}`;
  await until("the browser", async () => (await fetch(`${cdp}/json/version`)).ok);
  const tab = (await (await fetch(`${cdp}/json/list`)).json()).find((t) => t.type === "page");
  const page = await attach(tab.webSocketDebuggerUrl);
  await page.send("Page.enable");
  await page.send("Network.enable");
  await page.send("Runtime.enable");
  await page.send("Log.enable");
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await page.send("Network.setExtraHTTPHeaders", { headers: { "accept-language": "en-US,en;q=0.9" } });
  for (const [name, value] of [["timon_session", witness.cookie], ["timon-locale", "en"]]) {
    await page.send("Network.setCookie", { name, value, url: origin });
  }

  mkdirSync(out, { recursive: true });
  const shoot = async (file) => {
    const shot = await page.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(shot.data, "base64"));
    console.log(`wrote ${file}`);
  };
  for (const scheme of ["dark", "light"]) {
    const put = await fetch(`http://127.0.0.1:${witness.port}/api/prefs`, {
      method: "PUT", headers: { "content-type": "application/json", cookie: `timon_session=${encodeURIComponent(witness.cookie)}` }, body: JSON.stringify({ scheme }),
    });
    if (!put.ok) throw new Error(`could not set the ${scheme} scheme (${put.status})`);
    await page.send("Page.navigate", { url: `${origin}/?settings=${SETTINGS}` });
    await until(`the profiles list (${scheme})`, () => page.eval(`document.querySelectorAll('[data-testid="chrome-profile"]').length >= 4`), 180_000).catch(async (e) => {
      // Leave what the page showed, to see why (the pictures of a failed run are never part of the set).
      console.log(`page: ${await page.eval("location.href + ' :: ' + document.body.innerText.slice(0, 600)")}`);
      console.log(`page errors: ${problems.slice(0, 8).join(" --- ").slice(0, 2000)}`);
      console.log(`app output:\n${(webOut.out + webOut.err).slice(-2000)}`);
      await shoot(`debug-${scheme}.png`);
      throw e;
    });
    await page.eval(`document.fonts.ready.then(() => true)`);
    const dark = await page.eval(`document.documentElement.classList.contains('dark')`);
    if (dark !== (scheme === "dark")) throw new Error(`the page is not in the ${scheme} scheme`);
    await until("the states to settle", () => page.eval(`document.body.innerText.includes('Connected')`), 20_000);
    await sleep(1_500);
    // Where does the settings content scroll? The element that holds the "Advanced" fold and can scroll.
    const metrics = await page.eval(`(() => {
      const adv = [...document.querySelectorAll('details')].find((d) => /Advanced/i.test(d.textContent ?? ''));
      let el = adv?.parentElement;
      while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
      if (el) el.setAttribute('data-capture-scroller', '1');
      return el ? { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight } : null;
    })()`);
    console.log(`${scheme}: scroll metrics ${JSON.stringify(metrics)}`);
    await shoot(`39-app-chrome-extension-${scheme}.png`);
    if (metrics && metrics.scrollHeight - metrics.clientHeight > 100) { // a few pixels of scroll do not deserve a second picture
      await page.eval(`document.querySelector('[data-capture-scroller]').scrollTop = 1e6`);
      await sleep(400);
      await shoot(`40-app-chrome-extension-lower-${scheme}.png`);
    }
    // The "Connect a browser" block with a real code and the daemon's real address (the demo daemon issues a real one).
    await page.eval(`(() => { const s = document.querySelector('[data-testid="connect-browser"]'); const open = s && [...s.querySelectorAll('button')].find((b) => /Connect another browser/i.test(b.textContent ?? '')); open?.click(); })()`);
    await sleep(500);
    await page.eval(`(() => { const s = document.querySelector('[data-testid="connect-browser"]'); const gen = s && [...s.querySelectorAll('button')].find((b) => /Generate/i.test(b.textContent ?? '')); gen?.click(); })()`);
    const code = await until("the pairing code", () => page.eval(`!!document.querySelector('[data-testid="pair-code"]')`), 15_000).catch(() => false);
    if (code) {
      await page.eval(`document.querySelector('[data-testid="connect-browser"]').scrollIntoView({ block: 'center' })`);
      await sleep(400);
      await shoot(`41-app-connect-browser-${scheme}.png`);
    } else console.log(`${scheme}: no pairing code shown, the connect block was not captured`);
  }
  if (/error|⨯/i.test(webOut.err)) console.log(`app stderr:\n${webOut.err.slice(-1500)}`);
} finally {
  for (const fn of cleanups.reverse()) await Promise.resolve(fn()).catch(() => {});
}
