/**
 * The modes a backend honours, as the catalogue says (`supportedPermissionModes`):
 * the selectors offer only those; an unlisted auto runs in acceptEdits, any
 * other unlisted mode in plan.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultPermissionModeFor, effectivePermissionMode, offeredPermissionModes, supportedPermissionModesFor,
  unavailableModeReason, unavailableModesFor, unsupportedModeRunsAs, type BackendCatalog,
} from './backends';

const CATALOG: BackendCatalog = {
  defaultBackend: 'claude',
  backends: [
    { id: 'claude', label: 'Claude Code', models: [], defaultModel: null },
    { id: 'grok', label: 'Grok Build', models: [], defaultModel: null, supportedPermissionModes: ['plan', 'bypassPermissions'] },
    { id: 'grok@acct1', label: 'Grok Build', models: [], defaultModel: null, supportedPermissionModes: ['plan', 'bypassPermissions'] },
  ],
};

test('a backend that declares its modes is read from the catalogue, its account instances too', () => {
  assert.deepEqual(supportedPermissionModesFor(CATALOG, 'grok'), ['plan', 'bypassPermissions']);
  assert.deepEqual(supportedPermissionModesFor(CATALOG, 'grok@acct1'), ['plan', 'bypassPermissions']);
  for (const backend of ['claude', 'unknown', null, undefined]) {
    assert.equal(supportedPermissionModesFor(CATALOG, backend), null, String(backend));
  }
});

test('a mode outside the list runs as plan; a listed one, or no list, says nothing', () => {
  const two = ['plan', 'bypassPermissions'];
  for (const mode of ['default', 'acceptEdits', 'auto', 'dontAsk', 'workspace-write', '', null, undefined]) {
    assert.equal(unsupportedModeRunsAs(two, mode), 'plan', String(mode));
  }
  // An unset mode is the product default, auto: as itself, or acceptEdits without a judge.
  for (const unset of ['', null, undefined]) {
    assert.equal(unsupportedModeRunsAs(['plan', 'acceptEdits', 'auto'], unset), 'auto', String(unset));
    assert.equal(unsupportedModeRunsAs(['plan', 'acceptEdits'], unset), 'acceptEdits', String(unset));
  }
  assert.equal(unsupportedModeRunsAs(['plan', 'acceptEdits', 'auto'], 'typo'), 'plan');
  assert.equal(effectivePermissionMode(['plan', 'acceptEdits'], ''), 'acceptEdits');
  for (const mode of ['plan', 'bypassPermissions', 'read-only', 'danger-full-access']) {
    assert.equal(unsupportedModeRunsAs(two, mode), null, mode);
  }
  assert.equal(unsupportedModeRunsAs(['plan', 'auto'], 'workspace-write'), null);
  assert.equal(unsupportedModeRunsAs(null, 'auto'), null);
});

// A CLI with no judge of its own does not list `auto`: an agent left on it
// edits the project without asking, never falls to read-only.
const NO_JUDGE = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];

test('auto on a backend without a judge runs as acceptEdits; the other unlisted modes still as plan', () => {
  assert.equal(unsupportedModeRunsAs(NO_JUDGE, 'auto'), 'acceptEdits');
  assert.equal(unsupportedModeRunsAs(NO_JUDGE, 'workspace-write'), 'acceptEdits');
  assert.equal(unsupportedModeRunsAs(NO_JUDGE, 'dontAsk'), 'plan');
  assert.equal(unsupportedModeRunsAs(['plan', 'bypassPermissions'], 'auto'), 'plan', 'no acceptEdits either: plan');
  assert.equal(effectivePermissionMode(NO_JUDGE, 'auto'), 'acceptEdits');
  assert.equal(effectivePermissionMode(NO_JUDGE, 'plan'), 'plan');
  assert.equal(effectivePermissionMode(null, 'auto'), 'auto');
});

test('a new agent starts in auto when the backend has a judge or lists nothing, else in acceptEdits', () => {
  assert.equal(defaultPermissionModeFor(null), 'auto');
  assert.equal(defaultPermissionModeFor(['plan', 'acceptEdits', 'auto']), 'auto');
  assert.equal(defaultPermissionModeFor(NO_JUDGE), 'acceptEdits');
});

test('the offered modes follow the backend, in the selector\'s order, the kept ones always', () => {
  const all = ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions'] as const;
  assert.deepEqual(offeredPermissionModes(all, null), [...all]);
  assert.deepEqual(offeredPermissionModes(all, NO_JUDGE), ['default', 'acceptEdits', 'plan', 'bypassPermissions']);
  assert.deepEqual(offeredPermissionModes(all, ['plan'], ['default']), ['default', 'plan']);
});

test('a mode this machine takes away is read with its reason, an unset or sandbox-named mode as auto', () => {
  const fenced: BackendCatalog = {
    defaultBackend: 'codex',
    backends: [{
      id: 'codex', label: 'Codex', models: [], defaultModel: null,
      supportedPermissionModes: ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
      modeUnavailable: { auto: 'fenced' },
    }],
  };
  const unavailable = unavailableModesFor(fenced, 'codex');
  assert.deepEqual(unavailable, { auto: 'fenced' });
  for (const mode of ['auto', 'workspace-write', '', null, undefined]) {
    assert.equal(unavailableModeReason(unavailable, mode), 'fenced', String(mode));
  }
  for (const mode of ['acceptEdits', 'plan', 'bypassPermissions']) {
    assert.equal(unavailableModeReason(unavailable, mode), null, mode);
  }
  assert.equal(unavailableModesFor(CATALOG, 'claude'), null);
  assert.equal(unavailableModesFor(fenced, null), null);
  assert.equal(unavailableModeReason(null, 'auto'), null);
});
