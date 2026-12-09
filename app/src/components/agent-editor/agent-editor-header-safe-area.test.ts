/**
 * Issue #401: in a standalone iOS PWA there is no Safari chrome to push this
 * near-fullscreen dialog's header below the status bar / Dynamic Island, so
 * its own close cross must carry its own safe-area-aware top padding.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const source = readFileSync(fileURLToPath(new URL('./agent-editor.tsx', import.meta.url)), 'utf8');

test('the editor header pads for env(safe-area-inset-top), not a plain fixed top padding', () => {
  const header = source.match(/<header className="([^"]*)">/)?.[1];
  assert.ok(header, 'the header element is found');
  assert.match(header!, /pt-\[max\([^)]*env\(safe-area-inset-top\)[^)]*\)\]/, 'its top padding grows with the safe area');
  assert.doesNotMatch(header!, /\bpy-\d/, 'no plain py-* utility fighting the dedicated pt-[...] for the same property');
});
