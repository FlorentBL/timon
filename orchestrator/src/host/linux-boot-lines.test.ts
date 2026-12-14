/**
 * What building the Linux host prints. The daemon builds it at boot and
 * `timon doctor` builds it before its report, so a line here is read as the
 * verdict on the machine. Building it probes no fence: it cannot know whether
 * missions are fenced, and must not claim they are unprotected — a Landlock
 * machine under `filesystem: "enforce"` was told its masking was INERT.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-linux-boot-test-'));

const { TimonConfigSchema } = await import('../config/schema.js');
const { createLinuxHost } = await import('./linux.js');

function warningsWhileBuilding(filesystem: 'auto' | 'enforce' | 'off', runAs: string | null = null): string[] {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    createLinuxHost(TimonConfigSchema.parse({
      host: { docker: 'disabled', isolation: { filesystem, runAs } },
      secrets: { keyring: 'off' },
    }));
  } finally {
    console.warn = original;
  }
  return lines;
}

for (const filesystem of ['auto', 'enforce', 'off'] as const) {
  test(`building the host says nothing about the masking under filesystem "${filesystem}"`, () => {
    assert.deepEqual(warningsWhileBuilding(filesystem).filter((line) => /masking|INERT/i.test(line)), []);
  });
}

test('an unimplemented runAs is still refused loudly at boot', () => {
  const lines = warningsWhileBuilding('auto', 'timon-agent');
  assert.equal(lines.some((line) => line.includes('host.isolation.runAs="timon-agent" is IGNORED')), true);
});
