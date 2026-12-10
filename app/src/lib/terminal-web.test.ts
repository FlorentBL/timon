/**
 * The built-in terminal's client helpers: the stream stays on the page's
 * origin (the app server proxies it), and the phone key bar sends the bytes a
 * physical keyboard would.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearLineSequence, ctrlSequence, cwdLabel, insertStep, KEY_SEQUENCES, terminalStreamUrl, typedAtPrompt } from './terminal-web';

test('the stream URL follows the page scheme and host', () => {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  assert.equal(terminalStreamUrl(id, { protocol: 'https:', host: 'pc.tailnet.ts.net' }), `wss://pc.tailnet.ts.net/api/ui/terminal/web/sessions/${id}/ws`);
  assert.equal(terminalStreamUrl(id, { protocol: 'http:', host: '127.0.0.1:3110' }), `ws://127.0.0.1:3110/api/ui/terminal/web/sessions/${id}/ws`);
});

test('Ctrl+<key> maps to its control code', () => {
  assert.equal(ctrlSequence('c'), '\u0003');
  assert.equal(ctrlSequence('C'), '\u0003');
  assert.equal(ctrlSequence('d'), '\u0004');
  assert.equal(ctrlSequence('['), '\u001b');
  assert.equal(ctrlSequence('1'), null);
  assert.equal(ctrlSequence('ab'), null);
  assert.equal(KEY_SEQUENCES.up, '\u001b[A');
});

test('a tab is labelled by the last folder, whatever the separator', () => {
  assert.equal(cwdLabel('/home/user/webdev/timon'), 'timon');
  assert.equal(cwdLabel('C:\\Users\\robin\\proj\\'), 'proj');
});

test('text to type waits for a shell being started, else goes to the active one, the latest, or a new one', () => {
  const sessions = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(insertStep(sessions, 'a', false), { kind: 'type', sessionId: 'a' });
  assert.deepEqual(insertStep(sessions, 'gone', false), { kind: 'type', sessionId: 'b' });
  assert.deepEqual(insertStep(sessions, 'a', true), { kind: 'wait' }, 'an open with a folder: not into the old shell');
  assert.deepEqual(insertStep([], null, true), { kind: 'wait' });
  assert.deepEqual(insertStep([], null, false), { kind: 'create' });
});

test('the line at the prompt is emptied with the key the shell binds to it', () => {
  for (const posix of ['bash', '/bin/bash', '/usr/bin/zsh', '/opt/homebrew/bin/fish', '/bin/sh', '', null, undefined]) {
    assert.equal(clearLineSequence(posix), '\u0015', `Ctrl+U for ${String(posix)}`);
  }
  for (const powershell of ['powershell.exe', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'pwsh', 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\PowerShell.EXE']) {
    assert.equal(clearLineSequence(powershell), '\u001b[1;5H', `Ctrl+Home for ${powershell}`);
  }
  assert.equal(clearLineSequence('C:\\Windows\\System32\\cmd.exe'), '', 'cmd.exe binds no such key: nothing it could print');
  assert.equal(typedAtPrompt('/bin/zsh', 'agy acp --login'), '\u0015agy acp --login');
});
