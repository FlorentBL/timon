/**
 * Static checks on .github/workflows/release.yml: what it may reach is fixed
 * by its text, and it cannot be run before it reaches GitHub. No YAML parser
 * at the repository root: the checks read the file line by line, which its
 * plain block style allows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWorkflow } from './workflow-text.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (name) => readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');
const text = read('release.yml');
const lines = text.split('\n');
const uncomment = (line) => line.replace(/(^|\s)#.*$/, '');
/** Lines without their comment: a comment may explain what the workflow does not do. */
const code = lines.map(uncomment).join('\n');
/** The reusable workflow the build job calls: the release's build steps live there. */
const packages = readWorkflow('build-packages.yml');

const JOBS = ['check', 'build', 'smoke', 'attest', 'draft', 'publish', 'site', 'npm-pack', 'npm'];
/** The Apple secrets a macOS leg on a hosted runner signs and notarizes with (docs/RELEASE-MAC-SIGNING.md). */
const MAC_SECRETS = ['TIMON_MAC_CSC_LINK', 'TIMON_MAC_CSC_KEY_PASSWORD', 'TIMON_MAC_NOTARY_API_KEY', 'TIMON_MAC_NOTARY_API_KEY_ID', 'TIMON_MAC_NOTARY_API_ISSUER'];
/** The secrets each job may name, and nothing else anywhere (the build passes them to build-packages.yml). */
const SECRETS = {
  build: [
    'TIMON_RELEASE_PRIVATE_KEY', 'TIMON_RELEASE_PUBLIC_KEY', 'TIMON_BUILD_GOOGLE_AGENT_CLIENT_ID', 'TIMON_BUILD_GOOGLE_AGENT_CLIENT_SECRET',
    ...MAC_SECRETS,
  ],
  publish: ['TIMON_RELEASE_ED25519_KEY', 'TIMON_RELEASE_P256_KEY'],
};
/** The write permissions each job may hold. */
const WRITES = { check: [], build: [], smoke: [], attest: ['attestations', 'id-token'], draft: ['contents'], publish: ['contents'], site: [], 'npm-pack': [], npm: ['id-token'] };

/** The jobs, by name, each with its own lines, comments removed (two-space indented keys under `jobs:`). */
function jobs() {
  const start = lines.indexOf('jobs:');
  assert.ok(start > 0, 'no jobs: block');
  const found = new Map();
  let current = null;
  for (const line of lines.slice(start + 1)) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) { current = m[1]; found.set(current, []); continue; }
    if (current && (line.startsWith('    ') || !line.trim() || /^\s*#/.test(line))) found.get(current).push(uncomment(line));
    else if (current && /^\S/.test(line)) current = null;
  }
  return found;
}

/** The steps of a job, each as its lines (a `      - ` item and what it holds). */
function steps(body) {
  const found = [];
  let inSteps = false;
  for (const line of body) {
    if (/^ {4}steps:\s*$/.test(line)) { inSteps = true; continue; }
    if (!inSteps) continue;
    if (/^ {4}\S/.test(line)) { inSteps = false; continue; }
    if (/^ {6}- /.test(line)) found.push([line]);
    else if (found.length) found.at(-1).push(line);
  }
  return found;
}

/** The text of each `run:` block, single line or literal block. */
function runBlocks() {
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    if (m[2] !== '|' && m[2] !== '>') { blocks.push(m[2]); continue; }
    const indent = m[1].length;
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() && lines[j].search(/\S/) <= indent) break;
      body.push(lines[j]);
    }
    blocks.push(body.join('\n'));
  }
  return blocks;
}

const jobText = (name) => jobs().get(name).join('\n');
const release = readWorkflow('release.yml');
const { keyOf, blockOf } = release;
const stepNamed = (job, name) => {
  const found = steps(jobs().get(job)).find((step) => step.some((line) => line.includes(`name: ${name}`)));
  assert.ok(found, `no step "${name}" in ${job}`);
  return found.join('\n');
};

test('release.yml runs on a push to main that changes the version, or by hand: never for a pull request', () => {
  const on = /^on:\n((?: {2}.*\n|\s*\n)+)/m.exec(text);
  assert.ok(on, 'no on: block');
  const triggers = on[1].split('\n').map((line) => /^ {2}([a-z_]+):/.exec(line)?.[1]).filter(Boolean);
  assert.deepEqual(triggers, ['push', 'workflow_dispatch']);
  assert.match(on[1], /^ {2}push:\n {4}branches: \[main\]\n {4}paths: \[orchestrator\/package\.json\]\n/m);
  assert.doesNotMatch(on[1], /tags:|inputs:/);
  for (const forbidden of ['pull_request', 'pull_request_target', 'workflow_run', 'issue_comment', 'repository_dispatch']) {
    assert.doesNotMatch(code, new RegExp(`\\b${forbidden}\\b`), `${forbidden} would let someone else's code near the environments`);
  }
});

test('only main of this repository goes past the first job, and every later job depends on it', () => {
  const found = jobs();
  assert.deepEqual([...found.keys()], JOBS);
  const ifOf = (name) => found.get(name).map((line) => /^ {4}if:\s*(.+)$/.exec(line)?.[1]).find(Boolean) ?? '';
  assert.match(ifOf('check'), /github\.repository == 'ai-timon\/timon'/);
  assert.match(ifOf('check'), /github\.ref == 'refs\/heads\/main'/);
  for (const name of JOBS.slice(1)) {
    assert.match(ifOf(name), /^needs\.check\.outputs\.release == 'true' && github\.ref == 'refs\/heads\/main'$/, `job ${name}: ${ifOf(name)}`);
  }
  // No always() nor !cancelled(): a job whose predecessor failed must not run.
  assert.doesNotMatch(code, /always\(\)|cancelled\(\)|failure\(\)/);
  const needsOf = (name) => found.get(name).map((line) => /^ {4}needs:\s*(.+)$/.exec(line)?.[1]).find(Boolean);
  assert.equal(needsOf('build'), 'check');
  assert.equal(needsOf('attest'), '[check, build]');
  assert.equal(needsOf('smoke'), '[check, build]');
  // A package that does not start is never drafted, so never published.
  assert.equal(needsOf('draft'), '[check, build, smoke, attest]');
  assert.equal(needsOf('publish'), '[check, draft]');
  assert.equal(needsOf('site'), '[check, publish]');
  // npm comes after the publication, apart from it: a failure there leaves the release published.
  assert.equal(needsOf('npm-pack'), '[check, publish]');
  assert.equal(needsOf('npm'), '[check, npm-pack]');
});

test('the first job releases a final version only, changed by the push, with no tag yet', () => {
  const decide = stepNamed('check', 'Read the version and decide');
  assert.match(decide, /\^\(0\|\[1-9\]\[0-9\]\*\)\\\.\(0\|\[1-9\]\[0-9\]\*\)\\\.\(0\|\[1-9\]\[0-9\]\*\)\$/, 'x.y.z only, no -rc');
  assert.match(decide, /git show "\$BEFORE:orchestrator\/package\.json"/);
  assert.match(decide, /git ls-remote --tags origin "refs\/tags\/v\$version"/);
  assert.match(decide, /release=true/);
  assert.match(jobText('check'), /--channel stable --no-expiry --output \.\.\/release-output --dry-run/);
});

test('the environments: release-build on the build, release on the publication, npm on the npm publication, nowhere else', () => {
  const found = jobs();
  for (const name of JOBS) {
    const environments = found.get(name).map((line) => /^ {4}environment:\s*(.*)$/.exec(line)?.[1]).filter((value) => value !== undefined);
    // The build calls build-packages.yml, whose job declares the environment.
    const expected = { publish: ['release'], npm: ['npm'] }[name] ?? [];
    assert.deepEqual(environments, expected, `job ${name}`);
  }
  assert.equal(packages.keyOf('build', 'environment'), "${{ inputs.purpose == 'release' && 'release-build' || 'nightly-build' }}");
  assert.equal(blockOf('build', 'with').find((line) => /^ {6}purpose:/.test(line))?.trim(), 'purpose: release');
});

test('each secret is named in its own job only, on the step that uses it', () => {
  const found = jobs();
  const named = new Set();
  for (const name of JOBS) {
    const body = found.get(name).join('\n');
    const secrets = [...body.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(secrets)].sort(), [...(SECRETS[name] ?? [])].sort(), `job ${name}`);
    secrets.forEach((secret) => named.add(secret));
    // On a step's env, never the job's: the other steps of the job (checkout,
    // setup-node, artifact actions) do not see it.
    assert.ok(!found.get(name).some((line) => /^ {4}env:/.test(line)), `job ${name} has a job-wide env`);
    if (name === 'build') {
      // Passed by name to the called workflow, each under its own name.
      const passed = blockOf('build', 'secrets');
      assert.deepEqual(passed.map((line) => line.trim()), SECRETS.build.map((secret) => `${secret}: \${{ secrets.${secret} }}`));
      assert.equal(found.get(name).filter((line) => /secrets\./.test(line)).length, SECRETS.build.length);
      continue;
    }
    for (const step of steps(found.get(name))) {
      for (const line of step.filter((l) => /secrets\./.test(l))) assert.match(line, /^ {10}[A-Z0-9_]+: \$\{\{ secrets\.[A-Za-z0-9_]+ \}\}\s*$/, `not a step variable: ${line.trim()}`);
    }
  }
  // In build-packages.yml: declared, optional (the nightly passes none), and
  // read on the two steps that use them only, as step variables.
  assert.match(packages.text, /^ {4}secrets:\n {6}TIMON_RELEASE_PRIVATE_KEY:\n {8}required: false\n {6}TIMON_RELEASE_PUBLIC_KEY:\n {8}required: false\n {6}TIMON_BUILD_GOOGLE_AGENT_CLIENT_ID:\n {8}required: false\n {6}TIMON_BUILD_GOOGLE_AGENT_CLIENT_SECRET:\n {8}required: false\n {6}TIMON_MAC_CSC_LINK:\n {8}required: false\n {6}TIMON_MAC_CSC_KEY_PASSWORD:\n {8}required: false\n {6}TIMON_MAC_NOTARY_API_KEY:\n {8}required: false\n {6}TIMON_MAC_NOTARY_API_KEY_ID:\n {8}required: false\n {6}TIMON_MAC_NOTARY_API_ISSUER:\n {8}required: false\n/m);
  assert.doesNotMatch(packages.code, /secrets: inherit|GITHUB_TOKEN|github\.token/);
  const readers = packages.steps('build').filter((step) => step.some((line) => /secrets\./.test(line)));
  assert.deepEqual(readers.map((step) => /name: (.+)$/m.exec(step.join('\n'))?.[1].trim()), ['Check the signing key is the one the clients pin', 'Build the package']);
  for (const step of readers) {
    for (const line of step.filter((l) => /secrets\./.test(l) && !/^ {10}TIMON_MAC_/.test(l))) assert.match(line, /^ {10}(TIMON_RELEASE_PRIVATE_KEY|TIMON_RELEASE_PUBLIC_KEY|TIMON_BUILD_GOOGLE_AGENT_CLIENT_ID|TIMON_BUILD_GOOGLE_AGENT_CLIENT_SECRET): \$\{\{ secrets\.\1 \}\}\s*$/, `not a step variable: ${line.trim()}`);
    // The Apple secrets reach a hosted macOS leg of a release, and no other: the guard is in the expression itself.
    for (const line of step.filter((l) => /^ {10}TIMON_MAC_[A-Z_]+: .*secrets\./.test(l))) {
      assert.match(line, /^ {10}(TIMON_MAC_[A-Z_]+): \$\{\{ matrix\.os == 'mac' && inputs\.purpose == 'release' && runner\.environment == 'github-hosted' && secrets\.\1 \|\| '' \}\}$/, `an unguarded Apple secret: ${line.trim()}`);
    }
  }
  assert.doesNotMatch(packages.stepNamed('build', 'Check the signing key'), /PRIVATE|GOOGLE/);
  // The Google client reaches the package build only.
  const build = packages.stepNamed('build', 'Build the package');
  assert.match(build, /^ {10}TIMON_BUILD_GOOGLE_AGENT_CLIENT_ID: \$\{\{ secrets\.TIMON_BUILD_GOOGLE_AGENT_CLIENT_ID \}\}$/m);
  assert.match(build, /^ {10}TIMON_BUILD_GOOGLE_AGENT_CLIENT_SECRET: \$\{\{ secrets\.TIMON_BUILD_GOOGLE_AGENT_CLIENT_SECRET \}\}$/m);
  assert.ok(!packages.job('build').some((line) => /^ {4}env:/.test(line)), 'build-packages.yml has a job-wide env');
  assert.doesNotMatch(code.slice(0, code.indexOf('\njobs:')), /secrets\.|^env:/m, 'a secret or a variable for the whole workflow');
  assert.ok(!named.has('GITHUB_TOKEN'));
});

test('the build gets no GitHub token, and the token-bearing jobs install nothing', () => {
  for (const build of [jobText('build'), packages.code]) {
    assert.doesNotMatch(build, /github\.token|GITHUB_TOKEN|GH_TOKEN|secrets\.GITHUB/);
    assert.doesNotMatch(build, /--publish\s+(always|onTag|onTagOrDraft)/);
  }
  for (const name of ['check', 'attest', 'site']) assert.doesNotMatch(jobText(name), /github\.token|GH_TOKEN/, `job ${name}`);
  // The draft and the publication run publish.mjs, plain Node, from the built
  // commit: no npm, so no dependency's script runs next to the tokens and keys.
  for (const name of ['draft', 'publish']) {
    const body = jobText(name);
    assert.doesNotMatch(body, /\bnpm\b|\bnpx\b|cache: npm/, `job ${name} installs packages`);
    assert.match(body, /package-manager-cache: false/);
  }
  // The manifest keys reach publish.mjs only, never the anonymous check after it.
  const publish = stepNamed('publish', 'Publish the release');
  assert.match(publish, /TIMON_RELEASE_ED25519_KEY: \$\{\{ secrets\.TIMON_RELEASE_ED25519_KEY \}\}/);
  assert.match(publish, /TIMON_RELEASE_P256_KEY: \$\{\{ secrets\.TIMON_RELEASE_P256_KEY \}\}/);
  const served = stepNamed('publish', 'Check that the latest release serves the new lists');
  assert.doesNotMatch(served, /TIMON_RELEASE_|GH_TOKEN|github\.token|secrets\./);
});

test('permissions: read by default, each job declares its own, and writes only what it needs', () => {
  assert.match(text, /^permissions:\n {2}contents: read\n/m, 'the workflow default is contents: read');
  assert.doesNotMatch(code, /write-all|read-all/);
  for (const [name, body] of jobs()) {
    const start = body.findIndex((line) => /^ {4}permissions:\s*$/.test(line));
    assert.ok(start >= 0, `job ${name} declares no permissions`);
    const granted = [];
    for (const line of body.slice(start + 1)) {
      const m = /^ {6}([a-z-]+):\s*(read|write|none)\s*$/.exec(line);
      if (!m) break;
      granted.push(m);
    }
    const writes = granted.filter((m) => m[2] === 'write').map((m) => m[1]).sort();
    assert.deepEqual(writes, WRITES[name], `job ${name} writes ${writes.join(', ')}`);
    assert.deepEqual(granted.filter((m) => m[2] === 'read').map((m) => m[1]), name === 'attest' || !writes.includes('contents') ? ['contents'] : [], `job ${name} reads more than contents`);
  }
});

test('the attestation token never shares a job with npm or the built code', () => {
  const body = jobText('attest');
  assert.match(body, /actions\/attest-build-provenance@/);
  assert.doesNotMatch(body, /actions\/checkout@|actions\/setup-node@/);
  assert.doesNotMatch(body, /\bnpm\b|\bnpx\b|\bnode\b/);
  assert.match(body, /sha256sum --strict -c SHA256SUMS/);
  assert.ok(body.indexOf('sha256sum') < body.indexOf('attest-build-provenance'), 'the sums are checked after the attestation');
  assert.match(body, /create-storage-record:\s*false/);
  for (const build of [jobText('build'), packages.code]) assert.doesNotMatch(build, /id-token|attestations:|attest-build-provenance/);
});

test('every leg the build uploads is attested, then laid out for publish.mjs', () => {
  const legs = ['linux-x64', 'linux-arm64', 'mac-arm64', 'mac-x64', 'windows-x64'];
  assert.match(jobText('attest'), new RegExp(`leg: \\[${legs.join(', ')}\\]`));
  assert.match(jobText('attest'), /name: timon-\$\{\{ needs\.check\.outputs\.version \}\}-\$\{\{ matrix\.leg \}\}/);
  for (const name of ['draft', 'publish']) {
    const step = stepNamed(name, 'Lay out the builds');
    assert.match(step, new RegExp(`for leg in ${legs.join(' ')}; do`));
    // The three legs publish.mjs reads today keep their folder; the others are <os>-<arch>.
    assert.match(step, /case "\$leg" in linux-x64\|mac-arm64\|windows-x64\) dir="\$\{leg%-\*\}" ;; \*\) dir="\$leg" ;; esac/);
    assert.match(step, /mv "downloads\/timon-\$VERSION-\$leg" "input\/\$VERSION\/\$dir"/);
  }
});

test('the build: five legs, stable without expiry, stopped as a whole when one fails', () => {
  assert.equal(keyOf('build', 'uses'), './.github/workflows/build-packages.yml', 'the build steps are the ones the nightly runs');
  const given = Object.fromEntries(blockOf('build', 'with').map((line) => /^ {6}([a-z-]+):\s*(.*?)\s*$/.exec(line)).filter(Boolean).map((m) => [m[1], m[2]]));
  assert.deepEqual(given, {
    purpose: 'release',
    version: '${{ needs.check.outputs.version }}',
    // The build pins the commit the first job read.
    sha: '${{ needs.check.outputs.sha }}',
    node: '${{ needs.check.outputs.node }}',
    expires: 'never',
    'fail-fast': 'true',
    'retention-days': '30',
  });
  assert.doesNotMatch(code, /--expires|--channel beta|--key-dir/);
  const build = packages.job('build').join('\n');
  assert.match(build, /fail-fast: \$\{\{ inputs\.fail-fast \}\}/);
  assert.doesNotMatch(build, /continue-on-error/);
  // Five legs, a system and an architecture each, on native runners.
  for (const [os, arch, runner] of [['linux', 'x64', 'ubuntu-24\\.04'], ['linux', 'arm64', 'ubuntu-24\\.04-arm'], ['mac', 'x64', 'macos-15-intel'], ['windows', 'x64', 'windows-latest']]) {
    assert.match(build, new RegExp(`\\{ os: ${os}, arch: ${arch}, runner: ${runner} \\}`));
  }
  assert.equal((build.match(/^ {10}- \{ os: /gm) ?? []).length, 5, 'one leg per system and architecture');
  // A release builds the Apple Silicon package on the project's Mac (org
  // runner group `release-mac`), never on the hosted runner the matrix names
  // for a nightly; the Intel Mac leg stays on its hosted runner.
  assert.equal(
    packages.keyOf('build', 'runs-on'),
    `\${{ matrix.os == 'mac' && matrix.arch == 'arm64' && inputs.purpose == 'release' && vars.TIMON_MAC_HOSTED_SIGNING != 'true' && fromJSON('["self-hosted", "macOS", "ARM64", "timon-release"]') || matrix.runner }}`,
  );
  assert.match(packages.blockOf('build', 'concurrency').join('\n'), /matrix\.arch == 'arm64' && inputs\.purpose == 'release' && vars\.TIMON_MAC_HOSTED_SIGNING != 'true' && 'timon-mac-runner'/);
  const step = packages.stepNamed('build', 'Build the package');
  assert.match(step, /if \[ "\$PURPOSE" = release \]; then\n {12}args=\(--version "\$VERSION" --channel stable --no-expiry --output \.\.\/release-output\)\n {12}if \[ "\$REQUIRE_MAC_SIGNATURE" = yes \]; then args\+=\(--require-mac-signature\); fi\n {12}node scripts\/release\/build-package\.mjs "\$\{args\[@\]\}"\n/);
  assert.match(build, /actions\/upload-artifact@/);
  assert.match(build, /name: timon-\$\{\{ inputs\.version \}\}-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.arch \}\}/, 'the artifact name the attestation and the draft download');
  assert.match(build, /ref: \$\{\{ inputs\.sha \}\}/);
  // The throwaway pair never reaches a release build.
  assert.match(packages.stepNamed('build', 'Throwaway signing keys'), /if: inputs\.purpose == 'nightly'/);
  assert.match(packages.stepNamed('build', 'Check the signing key'), /if: matrix\.os == 'linux' && matrix\.arch == 'x64' && inputs\.purpose == 'release'/);
});

test('the packages are installed and started before the draft, by the smoke test the nightly runs too', () => {
  assert.equal(keyOf('smoke', 'uses'), './.github/workflows/smoke-packages.yml');
  const given = Object.fromEntries(blockOf('smoke', 'with').map((line) => /^ {6}([a-z-]+):\s*(.*?)\s*$/.exec(line)).filter(Boolean).map((m) => [m[1], m[2]]));
  assert.deepEqual(given, {
    version: '${{ needs.check.outputs.version }}',
    sha: '${{ needs.check.outputs.sha }}',
    node: '${{ needs.check.outputs.node }}',
  });
  assert.equal(blockOf('smoke', 'secrets'), null, 'no secret reaches the smoke test');
  assert.equal(readWorkflow('nightly.yml').keyOf('smoke', 'uses'), './.github/workflows/smoke-packages.yml');
});

test('the draft goes without keys; the approved job attaches the lists to the release and opens no pull request', () => {
  const draft = stepNamed('draft', 'Create or complete the draft release');
  assert.match(draft, /node src\/scripts\/release\/publish\.mjs --version "\$VERSION" --input input --draft$/m);
  assert.match(draft, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  const publish = stepNamed('publish', 'Publish the release');
  // The lists in force are those the site serves: the latest release's.
  // A final version goes to beta first; release-promote.yml moves it to stable.
  assert.match(publish, /node src\/scripts\/release\/publish\.mjs --version "\$VERSION" --input input --previous-latest --channels beta --manifests-dir lists$/m);
  assert.match(publish, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(publish, /--draft|--dry-run|--previous /);
  // No checkout of main, no branch, no pull request, no token of its own.
  const body = jobText('publish');
  assert.doesNotMatch(body, /ref: main|path: site/);
  assert.doesNotMatch(code, /RELEASE_PR_TOKEN|gh pr |git push|git commit|chore\/releases-/);
  assert.equal(jobs().get('publish').filter((line) => /uses:\s*actions\/checkout@/.test(line)).length, 1, 'the built commit only');
});

test('the publication ends on what the site relays: the latest release serves the lists of this version', () => {
  const served = stepNamed('publish', 'Check that the latest release serves the new lists');
  assert.match(served, /https:\/\/github\.com\/\$REPO\/releases\/latest\/download\/\$name/);
  assert.match(served, /https:\/\/github\.com\/\$REPO\/releases\/download\/v\$VERSION\/\$name/);
  assert.match(served, /for name in releases\.json releases-install\.json; do/);
  assert.match(served, /cmp -s "tag-\$name" "latest-\$name"/);
  assert.match(served, /REPO: \$\{\{ github\.repository \}\}/);
  const order = steps(jobs().get('publish')).map((step) => /name: (.+)$/m.exec(step.join('\n'))?.[1]?.trim()).filter(Boolean);
  assert.deepEqual(order.slice(-2), ['Publish the release and sign the release lists', 'Check that the latest release serves the new lists']);
});

test('after the publication, the site is checked against the published commit, in a job of its own', () => {
  const body = jobText('site');
  // Read-only and anonymous: what anyone downloading the installer reads.
  assert.doesNotMatch(body, /secrets\.|github\.token|GH_TOKEN|TIMON_RELEASE_|environment:/);
  assert.doesNotMatch(body, /\bnpm\b|\bnpx\b|cache: npm/, 'the check installs nothing');
  assert.match(body, /package-manager-cache: false/);
  assert.match(body, /ref: \$\{\{ needs\.check\.outputs\.sha \}\}/, 'the scripts of the commit the publication tagged');
  const step = stepNamed('site', "Compare the site's install scripts with the published commit");
  assert.match(step, /SHA: \$\{\{ needs\.check\.outputs\.sha \}\}/);
  assert.match(step, /node scripts\/release\/check-site-install-scripts\.mjs --ref "\$SHA" --annotate/);
  // Only an unreachable site (exit 2) is tried again; a difference fails at once, and the job fails with the check.
  assert.match(step, /\[ "\$status" -eq 2 \] \|\| break/);
  assert.match(step, /exit 1\n/);
  assert.match(step, /exit "\$status"/);
  assert.doesNotMatch(step, /continue-on-error|\|\| true/);
  assert.doesNotMatch(body, /continue-on-error/);
});

test('the npm packages: built and checked without a token, published by OIDC alone from the archives', () => {
  // The build side: the built commit, the daemon's locked dependencies without
  // their install scripts, both consumer checks, then the archives and their sums.
  const pack = jobText('npm-pack');
  assert.doesNotMatch(pack, /id-token|secrets\.|github\.token|GH_TOKEN|NPM_TOKEN|NODE_AUTH_TOKEN|environment:/);
  assert.match(pack, /ref: \$\{\{ needs\.check\.outputs\.sha \}\}/);
  assert.match(pack, /npm ci --include=dev --ignore-scripts/);
  const order = ['packages/sdk', 'npm run build', 'npm run verify-consumer', 'packages/provider-testing', 'npm run build', 'npm run verify-consumer', 'npm pack --ignore-scripts', 'sha256sum sdk.tgz provider-testing.tgz > SHA256SUMS', 'actions/upload-artifact@'];
  let at = 0;
  for (const piece of order) {
    const next = pack.indexOf(piece, at);
    assert.ok(next >= 0, `npm-pack: "${piece}" missing or out of order`);
    at = next + piece.length;
  }
  assert.match(pack, /for package in sdk provider-testing; do/, 'the SDK first');

  // The publication side: no checkout, no install, no code of the repository;
  // the OIDC token, the npm registry, the sums, and no token of any kind.
  const publish = jobText('npm');
  assert.doesNotMatch(publish, /actions\/checkout@|npm ci|npm install|npm run|npx|(?:^|[\s;&|(])node\s+\S/m);
  assert.doesNotMatch(publish, /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN|github\.token|GH_TOKEN/);
  assert.match(publish, /registry-url: https:\/\/registry\.npmjs\.org\n/);
  assert.match(publish, /package-manager-cache: false/);
  assert.match(publish, /sha256sum --strict -c SHA256SUMS/);
  const step = stepNamed('npm', 'Publish what npm does not have yet');
  assert.match(step, /for package in sdk provider-testing; do/, 'the SDK first');
  assert.match(step, /npm publish "\.\/\$package\.tgz" --provenance --access public --ignore-scripts/);
  // Idempotent: a version npm has is skipped and named on the summary page.
  assert.match(step, /npm view "\$name@\$version" version/);
  assert.match(step, /already on npm, left alone" >> "\$GITHUB_STEP_SUMMARY"/);
  assert.ok(step.indexOf('on_npm; then') < step.indexOf('npm publish'), 'npm is asked before publishing');
  assert.doesNotMatch(step, /continue-on-error|\|\| true/);
  assert.doesNotMatch(publish, /continue-on-error/);
});

test('one release at a time, never cancelled half-way', () => {
  assert.match(text, /^concurrency:\n {2}group: release\n {2}cancel-in-progress: false\n/m);
});

test('every action is pinned on a full commit sha, its version in a comment, as in rc.yml', () => {
  const pins = (source) => {
    const found = new Map();
    // A local reusable workflow (./.github/workflows/…) comes from the same commit.
    for (const line of source.split('\n').filter((l) => /^\s*(?:- )?uses:/.test(l) && !/uses:\s*\.\//.test(l))) {
      const m = /^\s*(?:- )?uses:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+)@([0-9a-f]{40})\s+#\s*(v\d+(?:\.\d+){0,2})\s*$/.exec(line);
      assert.ok(m, `not pinned on a sha with its version: ${line.trim()}`);
      const [, action, sha] = m;
      if (found.has(action)) assert.equal(found.get(action), sha, `${action} is pinned twice differently`);
      found.set(action, sha);
    }
    return found;
  };
  const release = pins(text);
  // checkout, setup-node, download-artifact, attest-build-provenance; upload-artifact is in build-packages.yml.
  assert.ok(release.size >= 4);
  assert.ok(new Set([...release.keys(), ...packages.pins().keys()]).size >= 5);
  // The two release workflows move together: one update of an action pin covers both.
  const rc = pins(read('rc.yml'));
  for (const [action, sha] of release) if (rc.has(action)) assert.equal(sha, rc.get(action), `${action}: release.yml and rc.yml disagree`);
  for (const [action, sha] of packages.pins()) {
    for (const [other, map] of [['release.yml', release], ['rc.yml', rc]]) if (map.has(action)) assert.equal(sha, map.get(action), `${action}: build-packages.yml and ${other} disagree`);
  }
  assert.deepEqual(packages.checkoutsKeepingCredentials(), []);
});

test('every checkout leaves no credential behind', () => {
  const checkouts = lines.map((line, i) => (/uses:\s*actions\/checkout@/.test(line) ? i : -1)).filter((i) => i >= 0);
  assert.ok(checkouts.length >= 3);
  for (const i of checkouts) {
    const block = [];
    for (let j = i + 1; j < lines.length && !/^\s*- /.test(lines[j]) && lines[j].trim(); j++) block.push(lines[j]);
    assert.ok(block.some((line) => /persist-credentials:\s*false/.test(line)), `checkout at line ${i + 1} keeps its credentials`);
  }
});

test('every job has a time limit', () => {
  // A job that calls a reusable workflow takes none: the called job has its own.
  assert.equal(packages.keyOf('build', 'timeout-minutes'), '150');
  for (const [name, body] of jobs()) {
    if (body.some((line) => /^ {4}uses:/.test(line))) { assert.ok(['build', 'smoke'].includes(name), name); continue; }
    const limit = body.map((line) => /^ {4}timeout-minutes:\s*(\d+)\s*$/.exec(line)?.[1]).find(Boolean);
    assert.ok(limit, `job ${name} has no timeout-minutes`);
    assert.ok(Number(limit) > 0 && Number(limit) <= 180, `job ${name}: timeout ${limit}`);
  }
});

test('no expression is pasted into a shell script: values reach run blocks through env', () => {
  const blocks = runBlocks();
  assert.ok(blocks.length >= 10);
  for (const block of blocks) assert.doesNotMatch(block, /\$\{\{/, `expression inside run:\n${block}`);
});
