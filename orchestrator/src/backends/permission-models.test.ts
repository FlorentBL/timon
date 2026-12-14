import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  argsUnderFence, AUTO_MODE_FALLBACK, mergeJsonOptions, nestedSandboxProblems, PERMISSION_MODEL_OBLIGATIONS, resolveSupportedPermissionMode, sandboxLevelForPermissionMode,
} from './permission-models.js';
import { PERMISSION_MODELS } from './types.js';

test('permission_mode maps to the three sandbox levels, defaulting to the safe middle', () => {
  assert.equal(sandboxLevelForPermissionMode('plan'), 'read-only');
  assert.equal(sandboxLevelForPermissionMode('read-only'), 'read-only');
  assert.equal(sandboxLevelForPermissionMode('bypassPermissions'), 'danger-full-access');
  for (const mode of ['auto', 'acceptEdits', 'default', undefined, 'something-new']) {
    assert.equal(sandboxLevelForPermissionMode(mode), 'workspace-write', String(mode));
  }
});

test('every permission model says what a dialect owes for it', () => {
  assert.deepEqual(Object.keys(PERMISSION_MODEL_OBLIGATIONS).sort(), [...PERMISSION_MODELS].sort());
});

test('supportedModes: a listed mode runs as itself, any other in plan, and no list changes nothing', () => {
  const two = ['plan', 'bypassPermissions'];
  assert.equal(resolveSupportedPermissionMode('bypassPermissions', two), 'bypassPermissions');
  assert.equal(resolveSupportedPermissionMode('danger-full-access', two), 'bypassPermissions', 'a sandbox name reads as its mode');
  for (const mode of ['plan', 'read-only', 'default', 'acceptEdits', 'auto', 'dontAsk', 'workspace-write', 'typo', undefined, null, '']) {
    assert.equal(resolveSupportedPermissionMode(mode, two), 'plan', String(mode));
  }
  assert.equal(resolveSupportedPermissionMode('auto', ['plan', 'auto']), 'auto');
  assert.equal(resolveSupportedPermissionMode('workspace-write', ['plan', 'auto']), 'auto');
  for (const mode of ['default', 'auto', 'bypassPermissions', 'typo']) {
    assert.equal(resolveSupportedPermissionMode(mode, undefined), mode);
  }
  assert.equal(resolveSupportedPermissionMode(undefined, undefined), undefined);
});

test('supportedModes: an auto the provider leaves out runs in acceptEdits when listed, never in plan', () => {
  const noJudge = ['plan', 'default', 'acceptEdits', 'bypassPermissions'];
  assert.equal(AUTO_MODE_FALLBACK, 'acceptEdits');
  assert.equal(resolveSupportedPermissionMode('auto', noJudge), 'acceptEdits');
  assert.equal(resolveSupportedPermissionMode('workspace-write', noJudge), 'acceptEdits', 'the sandbox name of auto too');
  // Only auto is lowered to acceptEdits: the other modes left out still run in plan.
  assert.equal(resolveSupportedPermissionMode('dontAsk', noJudge), 'plan');
  assert.equal(resolveSupportedPermissionMode('typo', noJudge), 'plan');
  // A list without acceptEdits keeps the fail-closed fallback.
  assert.equal(resolveSupportedPermissionMode('auto', ['plan', 'bypassPermissions']), 'plan');
});

test('supportedModes: an unset mode resolves as the product default, auto, never straight to plan', () => {
  const all = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions'];
  const noJudge = ['plan', 'default', 'acceptEdits', 'bypassPermissions'];
  for (const unset of [undefined, null, '']) {
    assert.equal(resolveSupportedPermissionMode(unset, all), 'auto', `${String(unset)} with a judge`);
    assert.equal(resolveSupportedPermissionMode(unset, noJudge), 'acceptEdits', `${String(unset)} without a judge`);
    assert.equal(resolveSupportedPermissionMode(unset, ['plan', 'bypassPermissions']), 'plan', `${String(unset)} with neither`);
  }
  // A typo is not unset: it stays fail-closed.
  assert.equal(resolveSupportedPermissionMode('atuo', all), 'plan');
  assert.equal(resolveSupportedPermissionMode('atuo', noJudge), 'plan');
  // No list: an unset mode is left to the provider, as before.
  assert.equal(resolveSupportedPermissionMode(null, undefined), undefined);
});

const LEVEL = { level: { flag: '--sandbox', off: 'danger-full-access', readOnly: ['read-only'] } } as const;

test('under the fence, the declared level option is turned off, in both spellings', () => {
  assert.deepEqual(argsUnderFence(['exec', '--sandbox', 'workspace-write', '-'], LEVEL),
    { args: ['exec', '--sandbox', 'danger-full-access', '-'], readOnly: false, levelMissing: false });
  assert.deepEqual(argsUnderFence(['exec', '--sandbox=workspace-write', '-'], LEVEL),
    { args: ['exec', '--sandbox=danger-full-access', '-'], readOnly: false, levelMissing: false });
});

test('a read-only level keeps the working tree read-only; the most restrictive occurrence decides', () => {
  assert.equal(argsUnderFence(['--sandbox', 'read-only'], LEVEL).readOnly, true);
  const twice = argsUnderFence(['--sandbox', 'workspace-write', '--sandbox=read-only'], LEVEL);
  assert.deepEqual(twice.args, ['--sandbox', 'danger-full-access', '--sandbox=danger-full-access']);
  assert.equal(twice.readOnly, true);
});

test('a level option missing from the launch is said, and nothing is invented', () => {
  assert.deepEqual(argsUnderFence(['exec', '-'], LEVEL), { args: ['exec', '-'], readOnly: false, levelMissing: true });
  // A dangling option has no value to replace.
  assert.equal(argsUnderFence(['exec', '--sandbox'], LEVEL).levelMissing, true);
});

test('offArgs go in front of the launch\'s own, and are never read as a level', () => {
  const declaration = { offArgs: ['--sandbox', 'read-only'], level: { flag: '--sandbox', off: 'none', readOnly: ['read-only'] } };
  assert.deepEqual(argsUnderFence(['run', '--sandbox', 'full'], declaration),
    { args: ['--sandbox', 'read-only', 'run', '--sandbox', 'none'], readOnly: false, levelMissing: false });
  assert.deepEqual(argsUnderFence(['-p'], { offArgs: ['--settings', '{}'] }).args, ['--settings', '{}', '-p']);
});

test('no declaration, no change', () => {
  const args = ['exec', '--sandbox', 'read-only'];
  const out = argsUnderFence(args, undefined);
  assert.deepEqual(out, { args, readOnly: false, levelMissing: false });
  assert.notEqual(out.args, args);
});

test('a nestedSandbox declaration is checked for its author', () => {
  assert.deepEqual(nestedSandboxProblems(LEVEL), []);
  assert.deepEqual(nestedSandboxProblems({ offArgs: ['--settings', '{"sandbox":{"enabled":false}}'] }), []);
  assert.ok(nestedSandboxProblems(null)[0]?.includes('{ level?, offArgs? }'));
  assert.ok(nestedSandboxProblems({ level: { flag: '--sandbox' } }).some((p) => p.includes('level.off')));
  assert.ok(nestedSandboxProblems({ offArgs: [] }).some((p) => p.includes('offArgs')));
  assert.ok(nestedSandboxProblems({ offArgs: Array.from({ length: 9 }, () => '-x') }).some((p) => p.includes('offArgs')));
  assert.ok(nestedSandboxProblems({ level: { flag: '--sandbox', off: 'x', readOnly: 'ro' } }).some((p) => p.includes('readOnly')));
  assert.ok(nestedSandboxProblems({ offArgs: ['-x'] }, 'nestedSandbox').every((p) => !p.includes('permission.')));
});

test('a JSON option the fence adds is folded into the launch\'s own, never passed twice', () => {
  const off = { offArgs: ['--settings', '{"sandbox":{"enabled":false}}'] } as const;
  const hooks = '{"hooks":{"PreToolUse":[]},"sandbox":{"network":true}}';
  const fenced = argsUnderFence(['-p', '--settings', hooks, '--model', 'x'], off);
  assert.equal(fenced.args.filter((a) => a === '--settings').length, 1);
  const value = JSON.parse(fenced.args[fenced.args.indexOf('--settings') + 1]!);
  assert.deepEqual(value, { hooks: { PreToolUse: [] }, sandbox: { network: true, enabled: false } });
  // A launch with no such option, or one whose value is a file, keeps the old prepend.
  assert.deepEqual(argsUnderFence(['-p'], off).args, ['--settings', '{"sandbox":{"enabled":false}}', '-p']);
  assert.deepEqual(mergeJsonOptions(['--settings', '{"a":1}'], ['--settings', '/tmp/s.json']),
    { offArgs: ['--settings', '{"a":1}'], launch: ['--settings', '/tmp/s.json'] });
});
