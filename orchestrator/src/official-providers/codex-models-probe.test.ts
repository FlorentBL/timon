/**
 * The models the Codex CLI itself offers (`codex debug models`), asked through the daemon's REAL
 * `ctx.provider.binary.converse`: a stand-in `codex` on the PATH prints a catalogue in the CLI's
 * schema. The catalogue falls back on the profile's frozen list when the host's `models_cache.json`
 * is missing, so this probe is what brings a model the CLI already offers into Timon.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const posix = process.platform !== 'win32';
const BIN = mkdtempSync(join(tmpdir(), 'timon-codex-models-probe-'));
process.on('exit', () => rmSync(BIN, { recursive: true, force: true }));
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
const ANSWER = join(BIN, 'answer.json');
const SEEN = join(BIN, 'seen.json');

/* `codex --version` answers the identity check; `codex debug models` prints `answer.json` (an object
   `{ code, stdout }`) and writes what it was started with to `seen.json`. */
if (posix) {
  const script = join(BIN, 'codex');
  writeFileSync(script, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    "const dir = require('node:path').dirname(process.argv[1]);",
    "if (process.argv[2] === '--version') { process.stdout.write('codex-cli 0.169.0\\n'); process.exit(0); }",
    "fs.writeFileSync(dir + '/seen.json', JSON.stringify({ args: process.argv.slice(2), codexHome: process.env.CODEX_HOME ?? null, marker: process.env.FAKE_MARKER ?? null }));",
    "const answer = JSON.parse(fs.readFileSync(dir + '/answer.json', 'utf8'));",
    'process.stdout.write(answer.stdout);',
    'process.exitCode = answer.code;',
  ].join('\n'));
  chmodSync(script, 0o755);
}

const { officialContext } = await import('../../tests/helpers/official-providers.js');
const { ctx } = await officialContext('provider-codex');
type Discovered = { slug: string; supportedReasoningLevels?: string[]; contextWindow?: number };
const probeModule = await import('../../official-providers/provider-codex/lib/models-probe.js') as {
  createCodexModels(services: typeof ctx.provider, binaryName: string, hostEnv?: Record<string, string | undefined>): {
    discover(profile: { id?: string; env?: Record<string, string> }): Promise<Discovered[]>;
  };
};

function answer(code: number, stdout: string): void {
  rmSync(SEEN, { force: true });
  writeFileSync(ANSWER, JSON.stringify({ code, stdout }));
}

function levels(...efforts: string[]) {
  return efforts.map((effort) => ({ effort, description: `${effort} reasoning` }));
}

const CATALOGUE = {
  models: [
    { slug: 'gpt-6.2-sol', visibility: 'list', priority: 1, context_window: 500_000, supported_reasoning_levels: levels('low', 'high', 'ultra') },
    { slug: 'gpt-6.2-astra', visibility: 'list', priority: 2, supported_reasoning_levels: levels('low', 'low', 'max') },
    { slug: 'gpt-reserve', visibility: 'hide', priority: 3 },
    { slug: 'gpt-6.2-sol', visibility: 'list', priority: 4 },
    { slug: 'gpt-odd', visibility: 'list', priority: 'first' },
  ],
};

test('the models the CLI lists, with their levels and window, from the home the catalogue reads', { skip: !posix }, async () => {
  answer(0, JSON.stringify(CATALOGUE));
  const { discover } = probeModule.createCodexModels(ctx.provider, 'codex', { CODEX_HOME: '/srv/codex-home' });
  const found = await discover({ id: 'codex', env: { FAKE_MARKER: 'profile-env' } });
  assert.deepEqual(found, [
    { slug: 'gpt-6.2-sol', supportedReasoningLevels: ['low', 'high', 'ultra'], contextWindow: 500_000 },
    { slug: 'gpt-6.2-astra', supportedReasoningLevels: ['low', 'max'] },
  ], 'a hidden model, a repeated slug and an entry of an unknown shape are left out');
  const seen = JSON.parse(readFileSync(SEEN, 'utf8')) as { args: string[]; codexHome: string | null; marker: string | null };
  assert.deepEqual(seen.args, ['debug', 'models']);
  assert.equal(seen.codexHome, '/srv/codex-home', 'the CLI answers from the home whose cache the catalogue reads');
  assert.equal(seen.marker, 'profile-env', 'the profile\'s own environment reaches the CLI');
});

test('a CLI that fails, prints no catalogue or lists nothing visible is no answer', { skip: !posix }, async () => {
  const { discover } = probeModule.createCodexModels(ctx.provider, 'codex', {});
  answer(1, JSON.stringify(CATALOGUE));
  await assert.rejects(discover({ id: 'codex' }), /exited/);
  answer(0, 'error: unrecognized subcommand \'debug\'');
  await assert.rejects(discover({ id: 'codex' }), /no model catalogue/);
  answer(0, JSON.stringify({ models: [{ slug: 'gpt-reserve', visibility: 'hide' }] }));
  await assert.rejects(discover({ id: 'codex' }), /no visible model/);
});

test('only the product\'s codex profile is asked, and never under the test runner', { skip: !posix }, async () => {
  answer(0, JSON.stringify(CATALOGUE));
  const outside = probeModule.createCodexModels(ctx.provider, 'codex', {});
  await assert.rejects(outside.discover({ id: 'my-responses-endpoint' }), /only the codex profile/);
  const underTests = probeModule.createCodexModels(ctx.provider, 'codex', { NODE_TEST_CONTEXT: 'child-v8' });
  await assert.rejects(underTests.discover({ id: 'codex' }), /test runner/);
  assert.equal(existsSync(SEEN), false, 'the CLI was never started');
});
