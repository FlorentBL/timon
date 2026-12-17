import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootTraceLine } from './boot-trace.js';

test('a boot trace line gives the whole milliseconds since the process started, then the step', () => {
  assert.equal(bootTraceLine('home lock held', 1234.6), '[boot-trace] +1235 ms home lock held');
  assert.match(bootTraceLine('now'), /^\[boot-trace\] \+\d+ ms now$/);
});

test('the start is traced around each step that can hold it back, on every OS', () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const perms = read('./home-permissions-boot.ts');
  const before = perms.indexOf("traceBootStep('home permissions: checking')");
  const after = perms.indexOf("traceBootStep('home permissions: checked')");
  const call = perms.indexOf('hardenHomePermissions(TIMON_HOME);');
  assert.ok(before > 0 && before < call && call < after, 'around the permission check, with no platform condition');
  assert.match(read('./log-boot.ts'), /installProcessLog[\s\S]*traceBootStep\('node ready'/, 'written once the dated log exists');
  assert.match(read('./home-lock-boot.ts'), /traceBootStep\('home lock held'\)/);
  assert.match(read('./boot.ts'), /await waitForDataUpdate\(\);\s*traceBootStep\(/);
  assert.match(read('./kernel-boot.ts'), /listening on[\s\S]{0,120}traceBootStep\('listening'\)/);
});
