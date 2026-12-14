/**
 * Issue #401: below the sm breakpoint SettingsDialogFrame goes fullscreen
 * (h-[100dvh]), so these headers sit flush against the top edge. In a
 * standalone iOS PWA that edge is the status bar / Dynamic Island, not a
 * Safari chrome that would have offset it on its own: both headers need a
 * safe-area-aware top padding to keep their close cross reachable.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const source = readFileSync(fileURLToPath(new URL('./settings-dialog.tsx', import.meta.url)), 'utf8');

test('both the account view header and the categories header pad for env(safe-area-inset-top)', () => {
  const headers = [...source.matchAll(/<header className="([^"]*)">/g)].map((m) => m[1] ?? '');
  assert.equal(headers.length, 2, 'the account header and the categories header');
  for (const header of headers) {
    assert.match(header, /pt-\[max\([^)]*env\(safe-area-inset-top\)[^)]*\)\]/, 'its top padding grows with the safe area');
    assert.doesNotMatch(header, /\bpy-\d/, 'no plain py-* utility fighting the dedicated pt-[...] for the same property');
  }
});
