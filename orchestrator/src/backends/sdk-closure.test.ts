/**
 * The provider conformance bench (`@timon-ai/provider-testing`, AGPL) runs the
 * daemon's provider runtime outside the daemon: it imports modules that live in
 * the daemon's tree and ships them. That is only safe while every module it
 * reaches is a LEAF: no database, no host adapter, no settings, no license. One
 * stray import (a helper that reads `paths.ts`, a type taken from `agent.ts`)
 * would drag the daemon into a provider author's tests — executing `paths.ts` at
 * load time, or shipping `license/` in the package — and nothing would say so.
 *
 * So the closure of the bench is pinned by name. Adding a module to it is a
 * decision: read it, then add it here. The bench reads the provider contract's
 * types and constants from the SDK (`packages/sdk/src/provider/`, MIT), which
 * reaches nothing outside the SDK (the last test).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ENTRIES = ['packages/provider-testing/src/index.ts'];

/** Every module the two entry points reach, with who pulled it in. */
function closure(entries = ENTRIES): { files: Map<string, string | null>; bare: Map<string, string>; unresolved: string[] } {
  const files = new Map<string, string | null>();
  const bare = new Map<string, string>();
  const unresolved: string[] = [];
  const queue = entries.map((entry) => resolve(REPO, entry));
  for (const entry of queue) files.set(entry, null);
  while (queue.length) {
    const file = queue.shift()!;
    const { importedFiles } = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) { bare.set(fileName, file); continue; }
      let target = resolve(dirname(file), fileName).replace(/\.js$/, '.ts');
      if (!existsSync(target)) {
        const index = resolve(dirname(file), fileName, 'index.ts');
        if (existsSync(index)) target = index; else { unresolved.push(`${fileName} from ${relative(REPO, file)}`); continue; }
      }
      if (!files.has(target)) { files.set(target, file); queue.push(target); }
    }
  }
  return { files, bare, unresolved };
}

const rel = (p: string): string => relative(REPO, p).split('\\').join('/');

/** The SDK's provider contract: MIT, reaching nothing outside the SDK (last test). */
const SDK_PROVIDER = 'packages/sdk/src/provider/';

/** What the published bench may be made of, besides the SDK's provider contract. */
const ALLOWED = new Set([
  'packages/sdk/src/provider.ts',
  'packages/sdk/src/dictation.ts',
  'packages/provider-testing/src/product-credential-dirs.ts',
  'packages/provider-testing/src/bind.ts',
  'packages/provider-testing/src/context.ts',
  'packages/provider-testing/src/dictation.ts',
  'packages/provider-testing/src/fake-cli.ts',
  'packages/provider-testing/src/hostile.ts',
  'packages/provider-testing/src/index.ts',
  'packages/provider-testing/src/acp-checks.ts',
  'packages/provider-testing/src/line-checks.ts',
  'packages/provider-testing/src/remote-checks.ts',
  'packages/provider-testing/src/runtime.ts',
  'packages/provider-testing/src/transcript.ts',
  'packages/provider-testing/src/types.ts',
  'orchestrator/src/ask-mcp.ts',
  'orchestrator/src/rate-limit.ts',
  'orchestrator/src/secrets/redact.ts',
  'orchestrator/src/backends/account-usage.ts',
  'orchestrator/src/backends/acp/auth.ts',
  'orchestrator/src/backends/acp/conversation-transport.ts',
  'orchestrator/src/backends/acp/driver.ts',
  'orchestrator/src/backends/acp/events.ts',
  'orchestrator/src/backends/acp/extensions.ts',
  // What each mission's ACP session announced of its own modes (TODO #1291): a Map and a source the daemon
  // sets, importing only the permission modes and a type of the driver.
  'orchestrator/src/backends/acp/live-session-modes.ts',
  // Which MCP tool a permission request is about (issue #588): a reading of the request and the WeakMap
  // that holds its result, no import.
  'orchestrator/src/backends/acp/mcp-identity.ts',
  'orchestrator/src/backends/acp/models.ts',
  'orchestrator/src/backends/acp/provider.ts',
  // The ACP provider marks its codec as declaring stdio MCP servers only (TODO #1071): a WeakSet and
  // two functions, no import at all.
  'orchestrator/src/backends/acp/stdio-only-mcp.ts',
  'orchestrator/src/backends/acp/transport.ts',
  'orchestrator/src/backends/acp/wire.ts',
  'orchestrator/src/backends/catalog-model.ts',
  'orchestrator/src/backends/session-questions.ts',
  'orchestrator/src/backends/codecs/acp-rpc.ts',
  'orchestrator/src/backends/codecs/events.ts',
  'orchestrator/src/backends/codecs/json-lines.ts',
  'orchestrator/src/backends/codecs/stream-json.ts',
  'orchestrator/src/backends/codex-mcp-approval.ts',
  'orchestrator/src/backends/command-policy.ts',
  'orchestrator/src/backends/credential-home-dirs.ts',
  'orchestrator/src/backends/dialect-check.ts',
  'orchestrator/src/backends/engine/definition.ts',
  'orchestrator/src/backends/engine/definition-check.ts',
  'orchestrator/src/backends/engine/driver-brand.ts',
  'orchestrator/src/backends/engine/engine.ts',
  'orchestrator/src/backends/engine/index.ts',
  'orchestrator/src/backends/engine/legacy.ts',
  'orchestrator/src/backends/engine/native.ts',
  'orchestrator/src/backends/engine/line-splitter.ts',
  'orchestrator/src/backends/engine/lines-driver.ts',
  'orchestrator/src/backends/mcp-paths.ts',
  'orchestrator/src/backends/mcp-preapproved.ts',
  'orchestrator/src/backends/mcp-serialize.ts',
  'orchestrator/src/backends/model-ids.ts',
  'orchestrator/src/backends/package-cache-env.ts',
  'orchestrator/src/backends/oauth-store.ts',
  'orchestrator/src/backends/permission-models.ts',
  'orchestrator/src/backends/provider-agent-config.ts',
  'orchestrator/src/backends/provider-declarations.ts',
  'orchestrator/src/backends/provider-runtime.ts',
  'orchestrator/src/backends/provider-services.ts',
  'orchestrator/src/backends/reasoning-control.ts',
  'orchestrator/src/backends/remote-session.ts',
  'orchestrator/src/backends/scratch-dir.ts',
  'orchestrator/src/backends/span-types.ts',
  'orchestrator/src/backends/stream-json-spans.ts',
  'orchestrator/src/backends/types.ts',
  'orchestrator/src/backends/usage-error.ts',
]);

test('the provider bench reaches only the allowed leaf modules', () => {
  const { files, unresolved } = closure();
  assert.deepEqual(unresolved, [], 'imports that resolve to no file');
  const reached = [...files.keys()].map(rel).sort();
  const stray = reached.filter((f) => !ALLOWED.has(f) && !f.startsWith(SDK_PROVIDER));
  assert.deepEqual(
    stray.map((f) => `${f} (pulled in by ${rel(files.get(resolve(REPO, f)) ?? '?')})`), [],
    'a module joined the published bench. If that is intended, it must be a leaf (no database, host, settings or license): add it to ALLOWED once checked.',
  );
  const missing = [...ALLOWED].filter((f) => !reached.includes(f));
  assert.deepEqual(missing, [], 'allowed modules the bench no longer reaches: remove them from ALLOWED so the list stays the truth');
});

test('the only packages the bench imports are node: builtins', () => {
  const { bare } = closure();
  const outside = [...bare].filter(([specifier]) => !specifier.startsWith('node:'));
  assert.deepEqual(outside.map(([s, from]) => `${s} (from ${rel(from)})`), []);
});

test('the SDK provider entry reaches nothing outside the SDK', () => {
  const { files, bare, unresolved } = closure(['packages/sdk/src/provider.ts']);
  assert.deepEqual(unresolved, []);
  const outside = [...files.keys()].map(rel).filter((f) => f !== 'packages/sdk/src/provider.ts' && !f.startsWith(SDK_PROVIDER));
  assert.deepEqual(outside, [], '@timon-ai/sdk/provider is MIT: it carries its own copy of the provider contract, nothing of the daemon');
  assert.deepEqual([...bare.keys()].filter((s) => !s.startsWith('node:')), []);
});
