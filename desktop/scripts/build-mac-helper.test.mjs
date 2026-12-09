import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planMacHelperBuild } from './build-mac-helper.mjs';
import { describeHelperSignature } from './mac-signature.mjs';

test('the macOS helper build is skipped, not failed, off macOS or without swiftc', () => {
  assert.deepEqual(planMacHelperBuild({ platform: 'linux', swiftc: () => true }), { build: false, reason: 'not macOS (linux)' });
  assert.equal(planMacHelperBuild({ platform: 'win32', swiftc: () => true }).build, false);
  const missing = planMacHelperBuild({ platform: 'darwin', swiftc: () => false });
  assert.equal(missing.build, false);
  assert.match(missing.reason, /swiftc not found/);
  assert.deepEqual(planMacHelperBuild({ platform: 'darwin', swiftc: () => true }), { build: true });
});

test('the helper signature is described for each kind of identity', () => {
  assert.match(describeHelperSignature(null), /osascript/);
  assert.match(describeHelperSignature({ kind: 'adhoc', authority: null, hardened: false }), /asked again/);
  assert.match(describeHelperSignature({ kind: 'other', authority: 'Timon Local Signing', hardened: true }), /Timon Local Signing, hardened runtime: a stable identity/);
  assert.match(describeHelperSignature({ kind: 'developer-id', authority: 'Developer ID Application: Acme (ABCDE12345)', hardened: true }), /Developer ID .*hardened runtime/);
});

test('electron-builder ships the helper where macHelperSource looks, and does not re-sign it', () => {
  const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');
  assert.match(yml, /from: build-resources\/computer-use\n\s+to: computer-use\n/);
  assert.match(yml, /signIgnore:\n\s+- "\/Contents\/Resources\/computer-use\/"/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts.dist, /prepare:mac-helper && electron-builder/);
});
