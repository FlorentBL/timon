/**
 * Static checks on .github/workflows/build-packages.yml, the build steps
 * shared by release.yml and nightly.yml: what each purpose may reach, and how
 * the shared Mac is split between them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWorkflow } from './workflow-text.mjs';

const wf = readWorkflow('build-packages.yml');

test('build-packages.yml is only ever called by another workflow', () => {
  assert.deepEqual(wf.triggers().names, ['workflow_call']);
  assert.match(wf.text, /^permissions:\n {2}contents: read\n/m);
  assert.deepEqual([...wf.jobs().keys()], ['build']);
  assert.deepEqual(wf.blockOf('build', 'permissions').map((line) => line.trim()), ['contents: read']);
  assert.doesNotMatch(wf.code, /write-all|read-all|:\s*write\s*$/m);
});

test('the purpose alone decides the environment, the channel, the expiry and the signing', () => {
  assert.match(wf.text, /^ {6}purpose:\n {8}description: release or nightly\n {8}required: true\n {8}type: string\n/m);
  const check = wf.stepNamed('build', 'Check the request');
  assert.match(check, /release\)\n\s+\[\[ "\$VERSION" =~ \^\$core\$ \]\]/);
  assert.match(check, /\[ "\$EXPIRES" = never \] \|\| \{ echo "::error::a release never expires"; exit 1; \}/);
  assert.match(check, /nightly\)\n\s+\[\[ "\$VERSION" =~ \^\$core-nightly\\\.\[1-9\]\[0-9\]\{7\}\$ \]\]/);
  assert.match(check, /\*\) echo "::error::purpose must be release or nightly"; exit 1 ;;/);
  // First step: nothing is checked out nor installed for a malformed request.
  assert.match(wf.steps('build')[0].join('\n'), /name: Check the request/);
  const build = wf.stepNamed('build', 'Build the package');
  assert.match(build, /args=\(--version "\$VERSION" --channel stable --no-expiry --output \.\.\/release-output\)\n(?:.*\n){1}\s+node scripts\/release\/build-package\.mjs "\$\{args\[@\]\}"\n {10}else\n {12}node scripts\/release\/build-package\.mjs --version "\$VERSION" --channel beta --expires "\$EXPIRES" --output \.\.\/release-output\n/);
  assert.doesNotMatch(wf.code, /--key-dir|--publish/);
});

test('a nightly signs with a pair made on the runner, and removes it whatever happens', () => {
  assert.match(wf.stepNamed('build', 'Throwaway signing keys'), /run: node src\/scripts\/release\/throwaway-keys\.mjs "\$RUNNER_TEMP"/);
  assert.match(wf.stepNamed('build', 'Remove the throwaway keys'), /if: always\(\) && inputs\.purpose == 'nightly'/);
  const order = wf.steps('build').map((step) => step.join('\n'));
  const at = (needle) => order.findIndex((step) => step.includes(needle));
  assert.ok(at('name: Throwaway signing keys') < at('name: Build the package'));
  assert.ok(at('name: Remove the throwaway keys') > at('name: Build the package'));
  assert.ok(at('name: Remove the throwaway keys') < at('uses: actions/upload-artifact@'), 'the keys are gone before the upload');
});

test('the project\'s Mac builds releases only: a nightly builds on a hosted macOS runner', () => {
  // The release Mac is named once, in runs-on, behind purpose release.
  assert.equal(
    wf.keyOf('build', 'runs-on'),
    `\${{ matrix.os == 'mac' && matrix.arch == 'arm64' && inputs.purpose == 'release' && vars.TIMON_MAC_HOSTED_SIGNING != 'true' && fromJSON('["self-hosted", "macOS", "ARM64", "timon-release"]') || matrix.runner }}`,
  );
  const selfHosted = wf.code.split('\n').filter((line) => /self-hosted"|timon-release/.test(line));
  assert.deepEqual(selfHosted.map((line) => line.trim().split(':')[0]), ['runs-on'], 'the release Mac appears in runs-on only');
  // What a nightly gets for macOS: hosted, arm64 like the release package.
  assert.match(wf.job('build').join('\n'), /^ {10}- \{ os: mac, arch: arm64, runner: macos-15 \}$/m);
  // The Intel Mac is built natively on a hosted runner, whatever the purpose.
  assert.match(wf.job('build').join('\n'), /^ {10}- \{ os: mac, arch: x64, runner: macos-15-intel \}$/m);
  assert.doesNotMatch(wf.job('build').join('\n'), /\{ os: mac, arch: \w+, runner: \[self-hosted/);
  // And a nightly that lands on a self-hosted runner anyway stops before any checkout or install.
  const check = wf.stepNamed('build', 'Check the request');
  assert.match(check, /RUNNER_KIND: \$\{\{ runner\.environment \}\}/);
  assert.match(check, /nightly\)\n(?:.*\n){2}\s+\[ "\$RUNNER_KIND" = github-hosted \] \|\| \{ echo "::error::a nightly builds on hosted runners only, never on the release Mac"; exit 1; \}/);
});

test('a nightly never waits for nor evicts a release: only a release leg holds the Mac group', () => {
  const concurrency = wf.blockOf('build', 'concurrency').map((line) => line.trim()).filter((line) => !line.startsWith('#'));
  assert.deepEqual(concurrency, [
    "group: ${{ matrix.os == 'mac' && matrix.arch == 'arm64' && inputs.purpose == 'release' && vars.TIMON_MAC_HOSTED_SIGNING != 'true' && 'timon-mac-runner' || format('build-packages-{0}-{1}-{2}-{3}', github.run_id, github.run_attempt, matrix.os, matrix.arch) }}",
    'cancel-in-progress: false',
  ]);
  // Not a group of a caller: GitHub cancels the caller when they share one.
  for (const caller of ['release.yml', 'nightly.yml']) {
    assert.doesNotMatch(readWorkflow(caller).code, /group:\s*timon-mac-runner|group: \$\{\{ github\.workflow \}\}/, caller);
  }
});

test('the Linux build tools are checked before the build, in one line', () => {
  const step = wf.stepNamed('build', 'Check the Linux build tools');
  // The musl compiler is the x86-64 one: the arm64 leg gets its own toolchain.
  assert.match(step, /if: matrix\.os == 'linux' && matrix\.arch == 'x64'/);
  assert.match(step, /run: for tool in objdump gcc x86_64-linux-musl-gcc docker; do command -v "\$tool" >\/dev\/null \|\| \{ echo "::error::\$tool is missing on this runner"; exit 1; \}; done$/m);
  const order = wf.steps('build').map((s) => s.join('\n'));
  const at = (name) => order.findIndex((s) => s.includes(`name: ${name}`));
  assert.ok(at('Install a baseline C library') < at('Check the Linux build tools'));
  assert.ok(at('Check the Linux build tools') < at('Build the package'));
});

test('the arm64 Linux leg has its own toolchain steps, and the x64 ones never run on it', () => {
  const install = wf.stepNamed('build', 'Install a static C library for the fence launcher (arm64)');
  assert.match(install, /if: matrix\.os == 'linux' && matrix\.arch == 'arm64'/);
  assert.match(install, /apt-get install -y -qq musl-tools linux-libc-dev/);
  // The headers live under the runner's own architecture name, never x86_64.
  assert.doesNotMatch(install, /x86_64/);
  assert.match(install, /\$\{machine\}-linux-musl/);
  const check = wf.stepNamed('build', 'Check the Linux build tools (arm64)');
  assert.match(check, /if: matrix\.os == 'linux' && matrix\.arch == 'arm64'/);
  assert.match(check, /run: for tool in gcc musl-gcc docker; do command -v "\$tool" >\/dev\/null \|\| \{ echo "::error::\$tool is missing on this runner"; exit 1; \}; done$/m);
  // x86-64 tooling (baseline C library, objdump, the x86_64 musl alias) is gated on x64.
  for (const name of ['Install a baseline C library', 'Check the Linux build tools']) {
    const step = wf.steps('build').map((s) => s.join('\n')).find((s) => s.includes(`name: ${name}`) && !s.includes('(arm64)'));
    assert.match(step, /if: matrix\.os == 'linux' && matrix\.arch == 'x64'/, name);
  }
  const order = wf.steps('build').map((s) => s.join('\n'));
  const at = (name) => order.findIndex((s) => s.includes(`name: ${name}`));
  assert.ok(at('Install a static C library for the fence launcher (arm64)') < at('Check the Linux build tools (arm64)'));
  assert.ok(at('Check the Linux build tools (arm64)') < at('Build the package'));
});

test('a self-hosted runner starts from a clean output', () => {
  const step = wf.stepNamed('build', 'Clear what an earlier run left');
  assert.match(step, /if: runner\.environment == 'self-hosted'/);
  assert.match(step, /run: rm -rf "release-output\/\$VERSION\/\$OS" "release-output\/\$VERSION\/\.work-\$OS"$/m);
});

test('every action is pinned, every checkout drops its credential, every value reaches a script through env', () => {
  assert.ok(wf.pins().size >= 3);
  assert.deepEqual(wf.checkoutsKeepingCredentials(), []);
  for (const block of wf.runBlocks()) assert.doesNotMatch(block, /\$\{\{/, `expression inside run:\n${block}`);
  assert.equal(wf.keyOf('build', 'timeout-minutes'), '150');
});

test('a release signs and notarizes the Mac packages on hosted runners once TIMON_MAC_HOSTED_SIGNING says the secrets exist', () => {
  // The switch is a repository variable: a job's runs-on cannot read a secret.
  assert.match(wf.keyOf('build', 'runs-on'), /vars\.TIMON_MAC_HOSTED_SIGNING != 'true' && fromJSON\(/);
  assert.match(wf.blockOf('build', 'concurrency').join('\n'), /vars\.TIMON_MAC_HOSTED_SIGNING != 'true' && 'timon-mac-runner'/);
  const step = wf.stepNamed('build', 'Build the package');
  // Required on both macOS legs, and only for a release, only once the switch is on.
  assert.match(step, /^ {10}REQUIRE_MAC_SIGNATURE: \$\{\{ matrix\.os == 'mac' && inputs\.purpose == 'release' && vars\.TIMON_MAC_HOSTED_SIGNING == 'true' && 'yes' \|\| '' \}\}$/m);
  // The five Apple secrets: the Mac, a nightly and the other systems get an empty string.
  const names = ['TIMON_MAC_CSC_LINK', 'TIMON_MAC_CSC_KEY_PASSWORD', 'TIMON_MAC_NOTARY_API_KEY', 'TIMON_MAC_NOTARY_API_KEY_ID', 'TIMON_MAC_NOTARY_API_ISSUER'];
  for (const name of names) {
    assert.match(step, new RegExp(`^ {10}${name}: \\$\\{\\{ matrix\\.os == 'mac' && inputs\\.purpose == 'release' && runner\\.environment == 'github-hosted' && secrets\\.${name} \\|\\| '' \\}\\}$`, 'm'));
    assert.match(wf.text, new RegExp(`^ {6}${name}:\\n {8}required: false\\n`, 'm'));
  }
  // Only the build step reads them, and the key check does not.
  assert.doesNotMatch(wf.stepNamed('build', 'Check the signing key'), /TIMON_MAC_/);
  assert.equal(wf.steps('build').filter((s) => s.some((line) => /secrets\.TIMON_MAC_/.test(line))).length, 1);
  // The switch is read in three places only: the runner, the group, the requirement.
  assert.equal((wf.code.match(/vars\.TIMON_MAC_HOSTED_SIGNING/g) ?? []).length, 3);
});
