import test from 'node:test';
import assert from 'node:assert/strict';
import { boundHookEvent, isHookEvent } from './hook-events.js';

const big = 'x'.repeat(100_000);

test('a hook event over the ceiling is cut, marked and carries its original size', () => {
  const stored = boundHookEvent('system', {
    type: 'system', subtype: 'hook_response', hook_name: 'SessionStart:startup', exit_code: 0,
    stdout: big, stderr: '',
  }, 4096) as Record<string, unknown>;
  const stdout = stored.stdout as string;
  assert.ok(Buffer.byteLength(stdout) < 4096 + 200);
  assert.match(stdout, /\[truncated by Timon: 95904 of 100000 bytes dropped\]$/);
  assert.deepEqual(stored.timon_truncated, { stdout: 100_000 });
  assert.equal(stored.hook_name, 'SessionStart:startup');
  assert.equal(stored.exit_code, 0);
});

test('the same text reported in output and stdout is kept once', () => {
  const stored = boundHookEvent('system', {
    type: 'system', subtype: 'hook_progress', stdout: big, stderr: '', output: big,
  }, 1024) as Record<string, unknown>;
  assert.equal('output' in stored, false);
  assert.ok(Buffer.byteLength(stored.stdout as string) < 1024 + 200);
});

test('a short hook event, and any other event, come back untouched', () => {
  const small = { type: 'system', subtype: 'hook_started', hook_name: 'a', stdout: 'hi' };
  assert.equal(boundHookEvent('system', small, 4096), small);
  const init = { type: 'system', subtype: 'init', stdout: big };
  assert.equal(boundHookEvent('system', init, 64), init);
  const assistant = { type: 'assistant', subtype: 'hook_response', stdout: big };
  assert.equal(boundHookEvent('assistant', assistant, 64), assistant);
  assert.equal(isHookEvent('system', null), false);
});

test('the cut never lands inside a multi-byte character', () => {
  const stored = boundHookEvent('system', {
    type: 'system', subtype: 'hook_response', stdout: '\u00e9'.repeat(5000),
  }, 101) as Record<string, unknown>;
  const kept = (stored.stdout as string).split('\n…')[0];
  assert.equal(kept.includes('�'), false);
  assert.ok(Buffer.byteLength(kept) <= 101);
});
