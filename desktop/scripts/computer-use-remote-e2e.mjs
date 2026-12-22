/**
 * End-to-end test of REMOTE computer use: `npm run test:computer-use-remote-e2e` (in desktop/, after
 * building orchestrator/dist).
 *
 * Two real daemons (orchestrator/dist, two temporary homes, two loopback ports) stand for the two
 * computers: the AGENT daemon (the VPS, where the agent runs) and the HOST daemon (the Mac, which owns
 * the screen). The host side is the real thing: the real computer-use service (the same
 * `startComputerUse` the app runs) and a real Electron window. The test acts as the person on both
 * sides, then as the agent:
 *
 *   1. the agent daemon issues a pairing code; the host daemon pairs it into its fleet (the code is
 *      redeemed over `POST /api/devices/redeem`, the machine is then saved in the host's fleet);
 *   2. the host person turns on sharing for that machine, with a policy for one test agent;
 *   3. the agent daemon gets an agent whose `computer_use_machine` is the host's device, and a mission
 *      token for it;
 *   4. through `/api/computer/:command` with that token: status, type, the accessibility tree,
 *      set_value, press, then the refusals of the host's policy (agent not allowed, application not
 *      shared), and what the host journaled. The real values are read back from the page.
 *      Also "All applications" on the host: no application listed there, the command is accepted, and
 *      an application the host excludes is refused again.
 *   5. the stop shortcut on the host is seen by the agent as a clean refusal.
 *
 * It types and clicks on the real screen, so it only runs on CI or when TIMON_COMPUTER_USE_E2E=1.
 * Without the macOS grants it checks nothing more than the clean refusal and passes with
 * "skipped: permissions". TIMON_E2E_REQUIRE_A11Y=1 makes a missing accessibility tree a failure.
 */
import { app, BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const orchestrator = process.env.TIMON_E2E_ORCHESTRATOR || join(root, '..', 'orchestrator');
const reportPath = process.env.TIMON_E2E_REPORT || join(root, 'computer-use-remote-e2e-report.txt');
const lines = [];
function log(message) {
  lines.push(message);
  console.log(message);
}

if (process.env.CI !== 'true' && process.env.TIMON_COMPUTER_USE_E2E !== '1') {
  console.error('Refusing to run: this test types and clicks on the real screen. Set TIMON_COMPUTER_USE_E2E=1 to run it on purpose.');
  process.exit(2);
}

// Same Chromium switches as the local e2e: no SUID sandbox on CI images, no GPU on a virtual display.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('no-sandbox');
  app.disableHardwareAcceleration();
  process.env.ACCESSIBILITY_ENABLED = '1';
}
app.commandLine.appendSwitch('force-renderer-accessibility');

const AGENT = 'remote-e2e';
const OTHER_AGENT = 'someone-else';
const PASSWORD = 'correct horse battery staple 42';
// The test application, by each of its names (the Electron binary this test runs under).
const ALLOWED = [...new Set(['Electron', 'electron', 'com.github.Electron', basename(process.execPath), app.getName()])];
const asApps = (mode) => ALLOWED.map((name) => ({ app: name, mode }));
const TYPED = 'hello remote 123';

let exitCode = 1;
let desktop = null;
let win = null;
const homes = [];
const children = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function finish(code) {
  exitCode = code;
  for (const child of children) { try { child.kill('SIGTERM'); } catch { /* already gone */ } }
  await sleep(300);
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  try { await desktop?.close(); } catch { /* Best effort: the process exits next. */ }
  try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* Same. */ }
  // The daemons' logs are kept in the report when the run failed: they say why a channel stayed shut.
  if (code !== 0) {
    for (const home of homes) {
      const text = await readFile(join(home, 'daemon.log'), 'utf8').catch(() => '');
      if (text) lines.push(`--- ${basename(home)} daemon.log (tail) ---`, ...text.split('\n').slice(-40));
    }
  }
  for (const home of homes) await rm(home, { recursive: true, force: true }).catch(() => {});
  await writeFile(reportPath, `${lines.join('\n')}\n`).catch(() => {});
  app.exit(exitCode);
}

function fail(message) {
  const error = new Error(message);
  error.expected = true;
  return error;
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** One request to a daemon. `cookie` is a person's session, `token` a bearer (a mission's, here). */
async function call(base, method, path, { body, cookie, token } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: response.status, json, headers: response.headers };
}

/** A real daemon from orchestrator/dist, on its own home and loopback port. */
async function startDaemon(label, home, port) {
  await mkdir(home, { recursive: true });
  // The two plugins this scenario needs: the fleet (off by default) and the computer-use routes (optional).
  // The action rules allow the two accessibility writes the scenario makes: with no rule, writing into a field
  // or pressing a control is refused by default, on whichever daemon the call reaches first.
  const actionRules = [
    { command: 'a11y_action', action: 'set_value', decision: 'allow' },
    { command: 'a11y_action', action: 'press', decision: 'allow' },
  ];
  await writeFile(join(home, 'timon.config.json'), JSON.stringify({ modules: { '@timon/machines': true, '@timon/computer-use': true }, computerUse: { actionRules } }));
  const logFile = createWriteStream(join(home, 'daemon.log'));
  const child = spawn(process.env.TIMON_E2E_NODE || 'node', [join(root, 'scripts', 'computer-use-remote-daemon.mjs'), orchestrator], {
    cwd: home,
    env: { ...process.env, TIMON_HOME: home, PORT: String(port), ELECTRON_RUN_AS_NODE: undefined },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(logFile, { end: false });
  child.stderr.pipe(logFile, { end: false });
  let exited = null;
  child.once('exit', (code, signal) => { exited = `exit ${code ?? signal}`; });
  children.push(child);
  const base = `http://127.0.0.1:${port}`;
  const until = Date.now() + 90_000;
  for (;;) {
    if (exited) throw fail(`The ${label} daemon stopped at start-up (${exited}); its log is at the end of the report.`);
    try {
      const probe = await call(base, 'GET', '/api/auth/me');
      if (probe.status > 0) break;
    } catch { /* not listening yet */ }
    if (Date.now() > until) throw fail(`The ${label} daemon did not answer within 90 s.`);
    await sleep(500);
  }
  log(`  ${label} daemon on ${base}`);
  return base;
}

/** The first account of a fresh daemon (the person), signed in: the session cookie. */
async function createPerson(base, label, home) {
  const email = `${label}@example.test`;
  // The operator's path (the daemon token of the home, as `timon init` uses): no e-mail code to read.
  const token = (await readFile(join(home, 'daemon-token'), 'utf8')).trim();
  const made = await call(base, 'POST', '/api/auth/setup', { token, body: { email, name: label, password: PASSWORD, licenseMode: 'free' } });
  if (made.status !== 201) throw fail(`Creating the ${label} account failed: HTTP ${made.status} ${JSON.stringify(made.json)}`);
  const cookies = made.headers.getSetCookie?.() ?? [];
  const session = cookies.map((value) => value.split(';')[0]).find((value) => value.startsWith('timon_session='));
  if (!session) throw fail(`The ${label} account got no session cookie.`);
  return { email, cookie: session };
}

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.TIMON_E2E_NODE || 'node', args, { env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: undefined }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`${args[0]} exited ${code}: ${err.slice(-400)}`))));
  });
}

async function main() {
  const hostHome = await mkdtemp(join(tmpdir(), 'timon-cu-remote-host-'));
  const agentHome = await mkdtemp(join(tmpdir(), 'timon-cu-remote-agent-'));
  homes.push(hostHome, agentHome);
  // The host daemon reads the desktop's provider descriptor from ITS home: the service writes it there.
  process.env.TIMON_HOME = hostHome;
  await app.whenReady();
  app.setAccessibilitySupportEnabled(true);

  const { startComputerUse } = await import('../dist-e2e/computer-use-electron.js');
  // The test window lives in this process, next to the service: the app would rightly refuse it as
  // one of Timon's (computer-use-e2e.mjs proves that guard). No process is Timon's here.
  desktop = await startComputerUse(hostHome, (key) => key, undefined, { ownPids: () => [] });

  log(`computer-use remote e2e on ${process.platform} (${process.arch}), electron ${process.versions.electron}`);
  const provider = JSON.parse(await readFile(join(hostHome, 'computer-native', 'provider.json'), 'utf8'));
  const localStatus = await (await fetch(`${provider.origin}/command`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${provider.token}` },
    body: JSON.stringify({ command: 'status', args: {}, actor: 'human' }),
  })).json();
  const desktopStatus = localStatus.result;
  if (!desktopStatus?.available) {
    if (process.platform === 'darwin' && String(desktopStatus?.reason).startsWith('permission-')) {
      log('skipped: permissions');
      return 0;
    }
    throw fail(`Computer use should be available here, got ${JSON.stringify(desktopStatus)}`);
  }

  win = new BrowserWindow({
    x: 120, y: 120, width: 640, height: 420, show: true, alwaysOnTop: true, frame: true, resizable: false,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const page = '<!doctype html><meta charset="utf-8"><title>timon remote e2e</title><body style="margin:0"><textarea id="t" style="position:absolute;left:40px;top:40px;width:480px;height:240px;font-size:24px"></textarea>'
    + '<input aria-label="Nom" style="position:absolute;left:40px;top:300px;width:240px;height:32px;font-size:20px">'
    + '<button id="go" style="position:absolute;left:300px;top:300px;height:36px;font-size:20px" onclick="document.getElementById(\'out\').textContent=\'clicked\'">Valider</button>'
    + '<p id="out" style="position:absolute;left:40px;top:350px;margin:0;font-size:20px"></p></body>';
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  win.show();
  win.focus();
  const js = (code) => win.webContents.executeJavaScript(code);
  const textarea = () => js('document.getElementById("t").value');
  const nameField = () => js('document.querySelector("input[aria-label=Nom]").value');
  const outText = () => js('document.getElementById("out").textContent');
  async function expectEventually(read, expected, label) {
    const deadline = Date.now() + 5000;
    let current = await read();
    while (current !== expected && Date.now() < deadline) { await sleep(100); current = await read(); }
    if (current !== expected) throw fail(`${label}: the page holds ${JSON.stringify(current)}, expected ${JSON.stringify(expected)}`);
    log(`  ✓ ${label}: ${JSON.stringify(current)}`);
  }
  await sleep(500);

  log('two daemons');
  const [hostPort, agentPort] = [await freePort(), await freePort()];
  const hostBase = await startDaemon('host', hostHome, hostPort);
  const agentBase = await startDaemon('agent', agentHome, agentPort);
  const hostPerson = await createPerson(hostBase, 'host', hostHome);
  const agentPerson = await createPerson(agentBase, 'agent', agentHome);

  log('pairing: the host pairs the agent daemon into its fleet');
  const code = await call(agentBase, 'POST', '/api/devices/pairing-codes', { cookie: agentPerson.cookie, body: {} });
  if (code.status !== 201 || !code.json?.code) throw fail(`The agent daemon issued no pairing code: HTTP ${code.status} ${JSON.stringify(code.json)}`);
  // Redeems the code over POST /api/devices/redeem (the agent daemon answers a device token) and saves the machine in the fleet.
  const paired = await call(hostBase, 'POST', '/api/machines/pair', {
    cookie: hostPerson.cookie, body: { url: agentBase, code: code.json.code, name: 'e2e-vps', device_name: 'e2e-mac' },
  });
  if (paired.status !== 201) throw fail(`Pairing failed: HTTP ${paired.status} ${JSON.stringify(paired.json)}`);
  const machine = paired.json.machine;
  const devices = await call(agentBase, 'GET', '/api/devices', { cookie: agentPerson.cookie });
  const device = (devices.json?.devices ?? []).find((candidate) => candidate.name === 'e2e-mac');
  if (!device) throw fail(`The agent daemon does not list the host as a device: ${JSON.stringify(devices.json)}`);
  log(`  ✓ machine ${machine.name} paired, the agent daemon sees the host as device ${device.id}`);
  const anonymous = await call(agentBase, 'POST', '/api/computer/hosts/hello', { body: { name: 'x', platform: 'x', status: {} } });
  if (anonymous.status !== 401) throw fail(`An anonymous host hello must be refused with 401, got ${anonymous.status}`);
  // The channel is the paired device's alone: a person's session is not a host either.
  const notDevice = await call(agentBase, 'POST', '/api/computer/hosts/hello', { cookie: agentPerson.cookie, body: { name: 'x', platform: 'x', status: {} } });
  if (notDevice.status !== 403) throw fail(`A person's session must be refused on the host channel with 403, got ${notDevice.status}`);

  log('sharing: the host person turns it on, with a policy for one agent');
  const sharePolicy = (agents) => call(hostBase, 'PUT', `/api/machines/${machine.id}/computer-policy`, { cookie: hostPerson.cookie, body: { share: true, agents } });
  const shared = await sharePolicy([{ agent: AGENT, apps: asApps('foreground') }]);
  if (shared.status !== 200) throw fail(`Saving the policy failed: HTTP ${shared.status} ${JSON.stringify(shared.json)}`);

  log('agent: pointed at the host');
  const created = await call(agentBase, 'POST', '/api/agents', {
    cookie: agentPerson.cookie,
    body: { name: AGENT, system_prompt: 'remote computer use e2e', config: { computer_use: true, computer_use_apps: asApps('foreground'), computer_use_machine: device.id } },
  });
  if (created.status >= 300) throw fail(`Creating the agent failed: HTTP ${created.status} ${JSON.stringify(created.json)}`);
  const missionToken = await runNode([join(root, 'scripts', 'computer-use-remote-mission.mjs'), orchestrator, AGENT, agentPerson.email], { TIMON_HOME: agentHome });
  if (!missionToken) throw fail('No mission token was issued.');

  // The host announces itself within a moment of sharing being turned on (the channel opens by itself).
  const hostsUntil = Date.now() + 30_000;
  let online = false;
  while (!online && Date.now() < hostsUntil) {
    const hosts = await call(agentBase, 'GET', '/api/computer/hosts', { cookie: agentPerson.cookie });
    online = (hosts.json?.hosts ?? []).some((host) => host.id === device.id && host.online);
    if (!online) await sleep(500);
  }
  if (!online) throw fail('The host never showed as connected on the agent daemon.');
  log('  ✓ the host shows as connected');

  const timings = [];
  async function send(command, args = {}, label = command) {
    const started = performance.now();
    const response = await call(agentBase, 'POST', `/api/computer/${command}`, { token: missionToken, body: args });
    const ms = Math.round(performance.now() - started);
    timings.push({ label, ms });
    log(`  ${label.padEnd(34)} ${String(ms).padStart(6)} ms  (HTTP ${response.status})`);
    return response;
  }
  async function agent(command, args, label) {
    const response = await send(command, args, label);
    if (response.status !== 200 || !response.json?.ok) throw fail(`${label ?? command} failed: HTTP ${response.status} ${JSON.stringify({ ...response.json, result: undefined })}`);
    return response.json.result;
  }
  async function expectRefusal(response, status, code, label) {
    if (response.status !== status || response.json?.code !== code) throw fail(`${label}: expected HTTP ${status} ${code}, got HTTP ${response.status} ${JSON.stringify(response.json)}`);
    log(`  ✓ ${label}: ${response.json.error}`);
  }

  log('agent drives the host: status, type');
  const status = await agent('status', {}, 'status');
  if (!status.available || status.stopped) throw fail(`The host's desktop should be available and running: ${JSON.stringify(status)}`);
  log(`  display ${status.display.width}x${status.display.height}, available=${status.available}`);
  await js('document.getElementById("t").focus()');
  await agent('type', { text: TYPED }, 'type');
  await expectEventually(textarea, TYPED, 'typed text arrived on the host');

  log('agent drives the host: accessibility (find by name, set_value, press)');
  win.focus();
  const windowArgs = {};
  const a11y = status.checks?.a11y;
  if (a11y !== 'ok') {
    if (process.env.TIMON_E2E_REQUIRE_A11Y === '1') throw fail(`The accessibility tree is required here, got checks.a11y=${a11y}.`);
    log(`  skipped: a11y (${a11y})`);
  } else {
    const findNode = async (query, accept) => {
      const until = Date.now() + 8000;
      let tree = null;
      // Chromium publishes its tree a moment after accessibility was switched on.
      while (Date.now() < until) {
        tree = await agent('a11y_tree', { ...windowArgs, query, maxDepth: 15 }, `a11y_tree (${query})`);
        const found = tree.nodes.find(accept);
        if (found) return found;
        await sleep(400);
      }
      throw fail(`No element matching "${query}" in the host's accessibility tree: ${JSON.stringify(tree?.nodes.map((n) => [n.role, n.name]))}`);
    };
    const field = await findNode('Nom', (n) => n.name === 'Nom' && ['textfield', 'textarea', 'combobox'].includes(n.role));
    const button = await findNode('Valider', (n) => n.role === 'button' && n.name === 'Valider');
    log(`  ✓ found field ${field.id} and button ${button.id}`);
    await agent('a11y_action', { id: field.id, action: 'set_value', value: 'timon' }, 'a11y_action set_value');
    await expectEventually(nameField, 'timon', 'set_value wrote the field on the host');
    await agent('a11y_action', { id: button.id, action: 'press' }, 'a11y_action press');
    await expectEventually(outText, 'clicked', 'press clicked the button on the host');
  }

  log('the host policy: both sides filter');
  const policyOf = async (agents) => {
    const saved = await sharePolicy(agents);
    if (saved.status !== 200) throw fail(`Saving the policy failed: HTTP ${saved.status} ${JSON.stringify(saved.json)}`);
  };
  const before = await textarea();
  // An agent absent from the policy is refused by the host, by name, whatever its own list says.
  await policyOf([{ agent: OTHER_AGENT, apps: asApps('foreground') }]);
  const notAllowed = await send('type', { text: 'LEAK' }, 'type (agent not in the policy)');
  await expectRefusal(notAllowed, 403, 'computer_remote_not_allowed', 'agent absent from the host policy');
  if (!String(notAllowed.json.error).includes(AGENT)) throw fail('The refusal should name the agent.');
  // An application the host does not share is refused by the desktop, with the agent still in the policy.
  await policyOf([{ agent: AGENT, apps: [{ app: 'definitely-not-this-app', mode: 'foreground' }] }]);
  const notShared = await send('type', { text: 'LEAK' }, 'type (application not shared)');
  await expectRefusal(notShared, 403, 'computer_app_not_allowed', 'application not shared by the host');
  if ((await textarea()) !== before) throw fail('A refused remote command changed the page.');
  // The stricter mode wins: the host shares the application in the background only.
  await policyOf([{ agent: AGENT, apps: asApps('background') }]);
  const backgroundOnly = await send('type', { text: 'LEAK' }, 'type (host shares in the background)');
  await expectRefusal(backgroundOnly, 403, 'computer_background_only', 'background wins over the agent\'s foreground');
  if ((await textarea()) !== before) throw fail('A refused remote command changed the page.');
  await policyOf([{ agent: AGENT, apps: asApps('foreground') }]);
  // The accessibility steps left the focus on the name field and the button: put it back in the
  // textarea first, or the '!' lands in another element (first local Linux run, 30/11).
  await js('document.getElementById("t").focus()');
  await agent('type', { text: '!' }, 'type (policy restored)');
  await expectEventually(textarea, `${before}!`, 'the host applies a changed policy at once');

  log('the host policy: "All applications" on the host');
  // No application is listed on the host: the agent's own list is the only filter, and it is accepted.
  await policyOf([{ agent: AGENT, apps: [], allApps: true, excludedApps: ['definitely-not-this-app'] }]);
  await js('document.getElementById("t").focus()');
  await agent('type', { text: '?' }, 'type (host: all applications)');
  await expectEventually(textarea, `${before}!?`, 'an application the host never listed is driven through "All applications"');
  // An exclusion of the host always wins, even for an application the agent lists.
  await policyOf([{ agent: AGENT, apps: [], allApps: true, excludedApps: ALLOWED }]);
  const excluded = await send('type', { text: 'LEAK' }, 'type (host excludes the application)');
  await expectRefusal(excluded, 403, 'computer_app_not_allowed', 'application excluded by the host');
  if ((await textarea()) !== `${before}!?`) throw fail('A command refused by a host exclusion changed the page.');
  await policyOf([{ agent: AGENT, apps: asApps('foreground') }]);

  log('journal: the host keeps who asked, never what was typed');
  const journal = await call(hostBase, 'GET', `/api/computer/journal?agent=${AGENT}&limit=50`, { cookie: hostPerson.cookie });
  const entries = journal.json?.entries ?? [];
  const typed = entries.find((entry) => entry.command === 'type' && entry.result === 'ok');
  if (!typed || typed.origin !== 'e2e-vps') throw fail(`The host journal should hold the type command with its origin machine: ${JSON.stringify(entries.slice(0, 3))}`);
  if (JSON.stringify(entries).includes(TYPED)) throw fail('The host journal holds typed text.');
  if (!entries.some((entry) => entry.result === 'computer_remote_not_allowed')) throw fail('The host journal should hold the refused command.');
  log(`  ✓ ${entries.length} entries on the host, origin ${typed.origin}`);
  const agentJournal = await call(agentBase, 'GET', `/api/computer/journal?agent=${AGENT}&limit=50`, { cookie: agentPerson.cookie });
  if (!(agentJournal.json?.entries ?? []).some((entry) => entry.command === 'type')) throw fail('The agent daemon journal should hold the type command.');
  if (JSON.stringify(agentJournal.json).includes(TYPED)) throw fail('The agent daemon journal holds typed text.');
  log('  ✓ the agent daemon journaled it too');

  // An agent never stops the host itself: a mission token is refused at the agent daemon, before the channel.
  const agentStop = await send('stop', {}, 'stop (agent token)');
  await expectRefusal(agentStop, 403, 'computer_command_user_only', 'an agent cannot stop or resume');

  log('stop on the host: the agent sees a clean refusal');
  // The person at the host stops from the host's own daemon. No route lets a person stop a remote host
  // from the agent daemon yet, so that direction is not covered here.
  const stopAsked = await call(hostBase, 'POST', '/api/computer/stop', { cookie: hostPerson.cookie, body: {} });
  if (stopAsked.status !== 200) throw fail(`The host person could not stop computer use: HTTP ${stopAsked.status} ${JSON.stringify(stopAsked.json)}`);
  const hostStatus = await call(hostBase, 'POST', '/api/computer/status', { cookie: hostPerson.cookie, body: {} });
  if (hostStatus.json?.result?.stopped !== true) throw fail(`The host's desktop should be stopped: ${JSON.stringify(hostStatus.json)}`);
  log('  ✓ stopped on the host');
  const afterStop = await send('type', { text: 'LEAK' }, 'type (after stop)');
  await expectRefusal(afterStop, 409, 'computer_stopped', 'the agent is refused once the host is stopped');
  await expectEventually(textarea, `${before}!?`, 'nothing changed after stop');

  const slowest = timings.reduce((a, b) => (b.ms > a.ms ? b : a));
  log(`slowest remote command: ${slowest.label} ${slowest.ms} ms; total ${timings.reduce((sum, t) => sum + t.ms, 0)} ms over ${timings.length} commands`);
  log('PASS');
  return 0;
}

const watchdog = setTimeout(() => {
  log('FAIL: timed out after 300 s');
  void finish(1);
}, 300_000);
watchdog.unref();

main().then(
  (code) => finish(code),
  (error) => {
    log(`FAIL: ${error instanceof Error ? (error.expected ? error.message : error.stack ?? error.message) : String(error)}`);
    return finish(1);
  },
);
