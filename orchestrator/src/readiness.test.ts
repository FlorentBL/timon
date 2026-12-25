/**
 * "What works on this machine" (GH #126): one case per state, and the same
 * verdict wherever it is read.
 */
// Isolate TIMON_HOME BEFORE any module that touches TIMON state (cf. test-home.ts).
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeReadiness, readinessLines, readinessOf, type ReadinessFacts, type ReadinessItem } from './readiness.js';

const { diagnose, formatDoctor } = await import('./doctor.js');
const { doctorOutcome } = await import('./host/diagnostic-report.js');

const iso: ReadinessFacts['missionIsolation'] = {
  configured: 'auto', mechanism: 'landlock', abi: 6, enforced: true, state: 'ready', launch: 'fenced', reason: null,
  message: 'enforced', gaps: [], unixSockets: 'deny', exceptions: { agents: [], projects: [] }, launcher: null, maskedPaths: 0,
};

const healthy: ReadinessFacts = {
  platform: 'linux',
  linux: { id: 'debian', idLike: [], prettyName: 'Debian 13', packageManager: 'apt' },
  binaries: [
    { name: 'git', path: '/usr/bin/git', ok: true, pinned: false, installCommand: 'sudo apt-get install -y git' },
    { name: 'docker', path: '/usr/bin/docker', ok: true, pinned: false, installCommand: 'sudo apt-get install -y docker.io' },
    { name: 'claude', path: null, ok: false, pinned: false, installCommand: 'npm install -g @anthropic-ai/claude-code',
      provider: { id: 'claude', label: 'Claude', brand: null, order: 0, suggested: true, seedsMainAgent: true } },
  ],
  capabilities: ['systemd', 'containers', 'gui', 'git', 'grepai', 'uvx'],
  docker: { present: true, usable: true, detail: 'server 27' },
  systemd: true,
  terminal: { available: true, reason: null },
  builtInBrowser: { provider: 'desktop', server: false, unit: null, problems: [] },
  missionIsolation: iso,
  storage: { path: '/home/x/.timon', freeBytes: 1e12, low: false },
  blockers: [],
};

const of = (items: ReadinessItem[], id: string): ReadinessItem => {
  const found = items.find((i) => i.id === id);
  assert.ok(found, `${id} is listed`);
  return found;
};

test('a machine that lacks nothing works everywhere', () => {
  const items = computeReadiness(healthy);
  assert.deepEqual(items.filter((i) => i.state !== 'ok'), []);
  for (const id of ['@timon/missions', '@timon/kanban', '@timon/git', '@timon/terminal-web', '@timon/browser-embedded']) of(items, id);
});

test('a missing program: the module is off or reduced, with the command of this distribution', () => {
  const items = computeReadiness({ ...healthy, capabilities: healthy.capabilities.filter((c) => c !== 'git') });
  const git = of(items, '@timon/git');
  assert.equal(git.state, 'off');
  assert.equal(git.reasons[0]!.action?.command, 'sudo apt-get install -y git');
  const kanban = of(items, '@timon/kanban');
  assert.equal(kanban.state, 'limited');
  assert.match(kanban.reasons[0]!.text, /git tasks|git project/);
});

test('a capability no command brings: the action says there is nothing to do', () => {
  const items = computeReadiness({ ...healthy, capabilities: healthy.capabilities.filter((c) => c !== 'systemd' && c !== 'grepai') });
  for (const id of ['@timon/resources-guard', '@timon/grepai']) {
    const item = of(items, id);
    assert.equal(item.state, 'off');
    // grepai lacks both: installing it would not help, so no command is offered.
    assert.deepEqual(item.reasons.map((r) => r.action), [{ code: 'nothing', text: 'Nothing to do on this machine.', command: null }]);
  }
});

test('a Docker daemon the doctor cannot reach is not usable, whatever the capability says', () => {
  const items = computeReadiness({ ...healthy, docker: { present: true, usable: false, detail: 'daemon unreachable' } });
  const item = of(items, '@timon/docker-supervision');
  assert.equal(item.state, 'off');
  assert.equal(item.reasons[0]!.action?.command, 'sudo systemctl start docker');
});

test('the doctor blockers switch missions off; an unfenced or full machine only limits them', () => {
  const blocked = of(computeReadiness({ ...healthy, blockers: ['node not found', 'no LLM backend installed (claude)'] }), '@timon/missions');
  assert.equal(blocked.state, 'off');
  assert.deepEqual(blocked.reasons.map((r) => r.code), ['node-missing', 'no-backend']);
  assert.equal(blocked.reasons[1]!.action?.command, 'npm install -g @anthropic-ai/claude-code');

  const unfenced = { ...iso, enforced: false, mechanism: 'none' as const, state: 'unsupported' as const, launch: 'unfenced' as const, message: 'NOT enforced' };
  const limited = of(computeReadiness({ ...healthy, missionIsolation: unfenced, storage: { ...healthy.storage, low: true } }), '@timon/missions');
  assert.equal(limited.state, 'limited');
  assert.deepEqual(limited.reasons.map((r) => r.code), ['isolation-unfenced', 'low-disk']);

  const refused = of(computeReadiness({ ...healthy, missionIsolation: { ...unfenced, launch: 'refused' } }), '@timon/missions');
  assert.equal(refused.state, 'off');
});

test('every doctor blocker stops missions: required Docker, no browser sandbox, one nobody knows', () => {
  const sandbox = { id: 'no-sandbox' as const, blocking: true, message: 'Chromium has no usable sandbox.', fix: 'sudo chmod 4755 /opt/x (or reinstall the package)' };
  const stopped = (blocker: string) => of(computeReadiness({
    ...healthy,
    docker: { present: true, usable: false, detail: 'daemon unreachable' },
    builtInBrowser: { provider: 'none', server: false, unit: null, problems: [sandbox] },
    blockers: [blocker],
  }), '@timon/missions');
  const docker = stopped('host.docker is "required" but Docker is unusable (daemon unreachable)');
  assert.equal(docker.state, 'off');
  assert.equal(docker.reasons[0]!.action?.command, 'sudo systemctl start docker');
  const chromium = stopped(`${sandbox.message} Repair: ${sandbox.fix}`);
  assert.equal(chromium.state, 'off');
  assert.equal(chromium.reasons[0]!.action?.command, 'sudo chmod 4755 /opt/x');
  const unknown = stopped('something new');
  assert.equal(unknown.state, 'off');
  assert.equal(unknown.reasons[0]!.text, 'something new');
});

test('containers switched off on purpose: no command to start Docker', () => {
  const without = { ...healthy, capabilities: healthy.capabilities.filter((c) => c !== 'containers') };
  const first = (facts: ReadinessFacts) => of(computeReadiness(facts), '@timon/docker-supervision').reasons[0]!;
  const configured = first({ ...without, containersOff: 'configured' });
  assert.equal(configured.code, 'containers-disabled');
  assert.equal(configured.action?.command, null);
  assert.match(configured.action!.text, /host\.docker/);
  assert.equal(first({ ...without, containersOff: 'temporary-home' }).action?.code, 'nothing');
  assert.equal(first(without).code, 'containers-late');
});

test('a Docker no command repairs gets a sentence, and grepai gets no npm command', () => {
  const docker = (platform: NodeJS.Platform, detail: string) => of(computeReadiness({
    ...healthy, platform, docker: { present: true, usable: false, detail },
  }), '@timon/docker-supervision').reasons[0]!.action!;
  assert.deepEqual([docker('darwin', 'daemon unreachable').code, docker('darwin', 'daemon unreachable').command], ['start-docker', null]);
  assert.equal(docker('linux', 'permission denied').code, 'docker-access');

  const grepai = of(computeReadiness({
    ...healthy,
    capabilities: healthy.capabilities.filter((c) => c !== 'grepai'),
    binaries: [...healthy.binaries, { name: 'grepai', path: null, ok: false, pinned: false, installCommand: 'npm install -g grepai' }],
  }), '@timon/grepai');
  assert.equal(grepai.reasons[0]!.action?.code, 'install-manually');
  assert.equal(grepai.reasons[0]!.action?.command, null);
});

test('a browser fix is a command when it is one, a code the screen translates otherwise', () => {
  const action = (id: 'host-unit-missing' | 'desktop-closed', fix: string) => of(computeReadiness({
    ...healthy, builtInBrowser: { provider: 'none', server: false, unit: null, problems: [{ id, blocking: true, message: 'm', fix }] },
  }), '@timon/browser-embedded').reasons[0]!;
  assert.equal(action('host-unit-missing', 'timon service install').action?.command, 'timon service install');
  const closed = action('desktop-closed', 'open the Timon app');
  assert.equal(closed.code, 'browser-desktop-closed');
  assert.equal(closed.action?.code, 'open-app');
});

test('the terminal and the browser follow what was measured, and are left out when nothing was', () => {
  const items = computeReadiness({
    ...healthy,
    terminal: { available: false, reason: "GLIBC_2.42' not found" },
    builtInBrowser: { provider: 'host', server: true, unit: null, problems: [{ id: 'no-fonts', blocking: false, message: 'no font', fix: 'sudo apt-get install fonts-noto' }] },
  });
  assert.equal(of(items, '@timon/terminal-web').state, 'off');
  assert.equal(of(items, '@timon/browser-embedded').state, 'limited');
  const unknown = computeReadiness({ ...healthy, terminal: undefined, builtInBrowser: undefined });
  assert.equal(unknown.some((i) => i.id === '@timon/terminal-web' || i.id === '@timon/browser-embedded'), false);
});

test('doctor, support report and route print the same verdicts from the same facts', () => {
  const report = diagnose();
  assert.ok(report.readiness.length > 0);
  // `/api/doctor` answers the report as JSON: what a reader gets back is what was computed.
  const overTheWire: unknown = JSON.parse(JSON.stringify(report));
  assert.deepEqual(readinessOf(overTheWire), JSON.parse(JSON.stringify(report.readiness)));
  const lines = readinessLines(report.readiness);
  const doctorText = formatDoctor(report);
  for (const line of lines) assert.ok(doctorText.includes(`  ${line}\n`), `doctor says: ${line}`);
  const reportLines = doctorOutcome(report).lines;
  assert.deepEqual(reportLines.slice(-lines.length), lines);
  // Every doctor blocker on missions is a verdict too: no "BLOCKING" beside "Works".
  if (report.blockers.length) assert.equal(of(report.readiness, '@timon/missions').state, 'off');
  assert.equal(readinessOf({ blockers: [] }), null, 'an older daemon has none');
});
