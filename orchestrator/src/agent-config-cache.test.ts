/**
 * An agent's config is kept in memory between reads: never stale, whoever edits
 * the file and however. The real clock runs: a copy is trusted only once its
 * file is a few seconds old, so the files are written first and the edits come
 * after that wait. Isolated TIMON_HOME.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-agent-config-cache-'));
const { loadConfig, loadListedAgentConfig } = await import('./agent-config.js');
const { AGENTS_DIR, agentConfig, agentDir } = await import('./paths.js');

function write(name: string, config: unknown): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(agentConfig(name), JSON.stringify(config));
}

const OLD = new Date(Date.UTC(2020, 0, 1));

before(async () => {
  for (const name of ['sable', 'cannelle', 'indigo', 'mousse', 'prune']) write(name, { model: 'a' });
  write('indigo-next', { model: 'b' });
  write('prune', { model: 'a', allowed_tools: ['Read'] });
  for (const name of ['cannelle', 'indigo', 'indigo-next']) utimesSync(agentConfig(name), OLD, OLD);
  // Past the 3 s during which a freshly written file is always read again.
  await sleep(3_200);
  for (const name of ['sable', 'cannelle', 'indigo', 'mousse', 'prune']) loadConfig(name);
});

test('an edit right after a read is seen, even with the same size and the same clock tick', () => {
  write('alex', { model: 'a' });
  assert.deepEqual(loadConfig('alex'), { model: 'a' });
  writeFileSync(agentConfig('alex'), JSON.stringify({ model: 'b' }));
  assert.deepEqual(loadConfig('alex'), { model: 'b' });
});

test('an edit from outside a file kept in memory is seen, same size or not', () => {
  assert.deepEqual(loadListedAgentConfig('sable'), { model: 'a' });
  writeFileSync(agentConfig('sable'), JSON.stringify({ model: 'b' }));
  assert.deepEqual(loadListedAgentConfig('sable'), { model: 'b' });
  writeFileSync(agentConfig('sable'), JSON.stringify({ model: 'longer' }));
  assert.deepEqual(loadListedAgentConfig('sable'), { model: 'longer' });
});

test('an edit whose tool puts the modification time back is seen', () => {
  const kept = statSync(agentConfig('cannelle'));
  assert.deepEqual(loadConfig('cannelle'), { model: 'a' });
  writeFileSync(agentConfig('cannelle'), JSON.stringify({ model: 'b' }));
  utimesSync(agentConfig('cannelle'), OLD, OLD);
  const edited = statSync(agentConfig('cannelle'));
  assert.equal(edited.mtimeMs, kept.mtimeMs);
  assert.equal(edited.size, kept.size);
  assert.deepEqual(loadConfig('cannelle'), { model: 'b' });
});

test('a folder swapped for another one, same size and times, is seen', () => {
  assert.deepEqual(loadConfig('indigo'), { model: 'a' });
  renameSync(agentDir('indigo'), join(AGENTS_DIR, 'indigo-old'));
  renameSync(agentDir('indigo-next'), agentDir('indigo'));
  assert.deepEqual(loadConfig('indigo'), { model: 'b' });
});

test('a removed config reads empty, a recreated one reads anew', () => {
  assert.deepEqual(loadConfig('mousse'), { model: 'a' });
  rmSync(agentConfig('mousse'));
  assert.deepEqual(loadConfig('mousse'), {});
  writeFileSync(agentConfig('mousse'), JSON.stringify({ model: 'c' }));
  assert.deepEqual(loadConfig('mousse'), { model: 'c' });
});

test('a caller cannot change what the next one reads, and a broken config throws every time', () => {
  const first = loadConfig('prune');
  first.model = 'changed';
  first.allowed_tools!.push('Write');
  assert.deepEqual(loadConfig('prune'), { model: 'a', allowed_tools: ['Read'] });
  writeFileSync(agentConfig('prune'), '{');
  assert.throws(() => loadConfig('prune'), SyntaxError);
  assert.throws(() => loadConfig('prune'), SyntaxError);
});
