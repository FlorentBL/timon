/**
 * Which missions are confined because of the account they act for, what a
 * fence must hold for them, and what of the home they still read to run.
 * The refusals matter more than the passes: an account that slips through as
 * trusted gets the operator's reach.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-confinement-test-'));

const { TimonConfigSchema } = await import('./config/schema.js');
const {
  accountConfinement, confinedToolchain, confinementGuaranteeProblem, confinementLimits, homeInstallRoot,
  CONFINED_LANDLOCK_MIN_ABI,
} = await import('./account-confinement.js');

const cfg = (accounts?: 'confined' | 'trusted') => TimonConfigSchema.parse({ host: { isolation: accounts ? { accounts } : {} } });
const ACCOUNTS: Record<string, { is_superadmin: boolean }> = {
  admin: { is_superadmin: true },
  employee: { is_superadmin: false },
};
const find = (id: string) => ACCOUNTS[id];

test('accounts default to confined in the configuration', () => {
  assert.equal(cfg().host.isolation.accounts, 'confined');
  assert.equal(TimonConfigSchema.safeParse({ host: { isolation: { accounts: 'open' } } }).success, false, 'an unknown value is refused, never read as trusted');
});

test('an account that is not a superadmin is confined, and so is one no account answers to', () => {
  assert.deepEqual(accountConfinement('employee', cfg(), find), { confined: true, reason: 'account' });
  assert.deepEqual(accountConfinement('ghost', cfg(), find), { confined: true, reason: 'unknown-account' });
});

test('the operator, the daemon\'s own work and a plugin\'s job are not confined', () => {
  assert.deepEqual(accountConfinement('admin', cfg(), find), { confined: false, reason: 'superadmin' });
  assert.deepEqual(accountConfinement(null, cfg(), find), { confined: false, reason: 'no-owner' });
  assert.deepEqual(accountConfinement(undefined, cfg(), find), { confined: false, reason: 'no-owner' });
  assert.deepEqual(accountConfinement('plugin:acme.jobs', cfg(), find), { confined: false, reason: 'plugin' });
});

test('trusted in the configuration lifts the confinement of every account', () => {
  assert.deepEqual(accountConfinement('employee', cfg('trusted'), find), { confined: false, reason: 'trusted-by-config' });
  assert.deepEqual(accountConfinement('ghost', cfg('trusted'), find), { confined: false, reason: 'trusted-by-config' });
});

test('a plugin-like id is only a plugin with the plugin prefix', () => {
  assert.equal(accountConfinement('plugin', cfg(), find).confined, true);
  assert.equal(accountConfinement('xplugin:acme', cfg(), find).confined, true);
});

test('Landlock must keep a read-only file from being emptied; Seatbelt holds', () => {
  assert.match(confinementGuaranteeProblem('landlock', 2) ?? '', /ABI 2.*empty files/);
  assert.equal(confinementGuaranteeProblem('landlock', CONFINED_LANDLOCK_MIN_ABI), null);
  assert.equal(confinementGuaranteeProblem('landlock', 6), null);
  assert.equal(confinementGuaranteeProblem('seatbelt', 0), null);
});

test('the namespace fence of a kernel without Landlock is refused with its own cause, not as Landlock ABI 0', () => {
  const problem = confinementGuaranteeProblem('landlock', 0, 'namespaces') ?? '';
  assert.match(problem, /no Landlock.*namespace fence.*not qualified/);
  assert.doesNotMatch(problem, /ABI 0/);
});

test('the limits name the network and temporary folders everywhere, signals where they stay open', () => {
  const recent = confinementLimits('linux', 'landlock', 6);
  assert.ok(recent.some((line) => line.startsWith('network:')));
  assert.ok(recent.some((line) => line.startsWith('shared temporary folders:')));
  assert.equal(recent.some((line) => line.startsWith('signals')), false, 'ABI 6 scopes signals');
  assert.ok(confinementLimits('linux', 'landlock', 4).some((line) => line.startsWith('signals: with Landlock ABI 4')));
  assert.ok(confinementLimits('darwin', 'seatbelt', 0).some((line) => line.startsWith('signals and system services')));
});

const POSIX = process.platform === 'win32' && 'POSIX home fixtures';
const H = '/home/tester';

test('the install root of a program is as narrow as can be found, never a shared folder of the home', { skip: POSIX }, () => {
  // A global npm package of an nvm Node: the whole Node prefix, which holds both.
  assert.equal(homeInstallRoot(`${H}/.nvm/versions/node/v22/lib/node_modules/@acme/cli/cli.js`, H), `${H}/.nvm/versions/node/v22`);
  assert.equal(homeInstallRoot(`${H}/.nvm/versions/node/v22/bin/node`, H), `${H}/.nvm/versions/node/v22`);
  assert.equal(homeInstallRoot(`${H}/.npm-global/lib/node_modules/tool/bin/tool.js`, H), `${H}/.npm-global`);
  // Under `~/.local` the prefix is shared with other programs' data: the package, or the folder, only.
  assert.equal(homeInstallRoot(`${H}/.local/lib/node_modules/@acme/cli/cli.js`, H), `${H}/.local/lib/node_modules/@acme/cli`);
  assert.equal(homeInstallRoot(`${H}/.local/lib/node_modules/tool/index.js`, H), `${H}/.local/lib/node_modules/tool`);
  assert.equal(homeInstallRoot(`${H}/.local/bin/claude`, H), `${H}/.local/bin`);
  assert.equal(homeInstallRoot(`${H}/.local/share/claude/versions/2.1.0`, H), `${H}/.local/share/claude/versions`);
  // `~/bin`'s parent is the home: the folder only. A file at the top of the home: the file only.
  assert.equal(homeInstallRoot(`${H}/bin/tool`, H), `${H}/bin`);
  assert.equal(homeInstallRoot(`${H}/tool`, H), `${H}/tool`);
  assert.equal(homeInstallRoot(`${H}/.config/tool`, H), `${H}/.config/tool`);
});

test('the toolchain follows links, leaves the system out and adds the git settings that exist', { skip: POSIX }, () => {
  const links: Record<string, string> = {
    [`${H}/.local/bin/claude`]: `${H}/.local/share/claude/versions/2.1.0`,
    [`${H}/.gitconfig`]: `${H}/.gitconfig`,
    [H]: H,
  };
  const existing = new Set([...Object.keys(links), `${H}/.local/share/claude/versions/2.1.0`]);
  const realpath = (path: string) => {
    if (!existing.has(path)) throw new Error('ENOENT');
    return links[path] ?? path;
  };
  const toolchain = confinedToolchain({ home: H, programs: [`${H}/.local/bin/claude`, '/usr/bin/node', null, 'relative/node'], realpath });
  assert.deepEqual(toolchain.sort(), [`${H}/.gitconfig`, `${H}/.local/bin`, `${H}/.local/share/claude/versions`].sort());
  assert.equal(toolchain.includes(H), false, 'never the home itself');
  assert.equal(toolchain.some((path) => path.endsWith(join('.config', 'git'))), false, 'a git folder that does not exist is left out');
});
