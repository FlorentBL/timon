/**
 * Static checks on .github/workflows/smoke-packages.yml, the smoke test the
 * release and the nightly build call: it installs packages system-wide, so it
 * must run on hosted runners only, and it holds no secret, no token and no
 * environment.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWorkflow } from './workflow-text.mjs';

const wf = readWorkflow('smoke-packages.yml');

test('smoke-packages.yml is called by a workflow, never started on its own', () => {
  const { names, block } = wf.triggers();
  assert.deepEqual(names, ['workflow_call']);
  assert.match(block, /^ {4}inputs:\n {6}version:\n/m);
  for (const input of ['version', 'sha', 'node']) assert.match(block, new RegExp(`^ {6}${input}:\\n(?: {8}.*\\n)*? {8}required: true\\n`, 'm'), input);
  assert.doesNotMatch(block, /secrets:/);
});

test('no secret, no token, no environment, read-only', () => {
  assert.doesNotMatch(wf.code, /secrets\.|github\.token|GITHUB_TOKEN|GH_TOKEN|environment:|id-token|write/);
  assert.match(wf.text, /^permissions:\n {2}contents: read\n/m);
  assert.deepEqual(wf.blockOf('smoke', 'permissions').map((line) => line.trim()), ['contents: read']);
  assert.doesNotMatch(wf.code, /\bnpm\b|\bnpx\b|cache: npm/, 'no dependency of the repository runs');
  assert.match(wf.code, /package-manager-cache: false/);
});

test('hosted runners only, one per system, every system to the end', () => {
  const smoke = wf.job('smoke').join('\n');
  assert.equal(wf.keyOf('smoke', 'runs-on'), '${{ matrix.runner }}');
  for (const [os, arch, runner] of [['linux', 'x64', 'ubuntu-24\\.04'], ['linux', 'arm64', 'ubuntu-24\\.04-arm'], ['mac', 'arm64', 'macos-15'], ['mac', 'x64', 'macos-15-intel'], ['windows', 'x64', 'windows-latest']]) {
    assert.match(smoke, new RegExp(`\\{ os: ${os}, arch: ${arch}, runner: ${runner} \\}`));
  }
  assert.doesNotMatch(smoke, /self-hosted|timon-release/);
  assert.match(smoke, /fail-fast: false/);
  const check = wf.stepNamed('smoke', 'Check the request');
  assert.match(check, /\[ "\$RUNNER_KIND" = github-hosted \] \|\| \{/);
  assert.match(check, /RUNNER_KIND: \$\{\{ runner\.environment \}\}/);
  const limit = Number(wf.keyOf('smoke', 'timeout-minutes'));
  assert.ok(limit > 0 && limit <= 60, `timeout ${limit}`);
});

test('it checks the artifact the build uploaded, with the script of the built commit', () => {
  const smoke = wf.job('smoke').join('\n');
  assert.match(smoke, /name: timon-\$\{\{ inputs\.version \}\}-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.arch \}\}/);
  assert.match(readWorkflow('build-packages.yml').job('build').join('\n'), /name: timon-\$\{\{ inputs\.version \}\}-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.arch \}\}/);
  assert.match(smoke, /ref: \$\{\{ inputs\.sha \}\}/);
  const run = wf.stepNamed('smoke', 'Install and start the packages');
  assert.match(run, /xvfb-run -a -s '-screen 0 1920x1080x24' node src\/scripts\/release\/smoke-package\.mjs --os "\$OS" --installers installers --logs smoke-logs/);
  assert.match(run, /\n {12}node src\/scripts\/release\/smoke-package\.mjs --os "\$OS" --installers installers --logs smoke-logs/);
  assert.doesNotMatch(run, /continue-on-error|\|\| true/);
  assert.doesNotMatch(smoke, /continue-on-error/);
});

test('every action is pinned as in release.yml, every checkout drops its credential, no expression in a script', () => {
  const pins = wf.pins();
  const release = readWorkflow('release.yml').pins();
  const packages = readWorkflow('build-packages.yml').pins();
  for (const [action, sha] of pins) {
    for (const other of [release, packages]) if (other.has(action)) assert.equal(sha, other.get(action), action);
  }
  assert.deepEqual(wf.checkoutsKeepingCredentials(), []);
  for (const block of wf.runBlocks()) assert.doesNotMatch(block, /\$\{\{/, `expression inside run:\n${block}`);
});
