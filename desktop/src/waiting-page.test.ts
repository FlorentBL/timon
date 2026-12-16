// french-ok-file: the French locale of the waiting page under test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitingPage, waitingUrl } from './waiting-page.js';
import { LIGHT_THEME, THEME } from './data-update.js';
import { FIRST_RUN_THEME } from './first-run-theme.js';

test('the waiting page paints the theme background of the scheme', () => {
  assert.ok(waitingPage('en', 'dark', 'service').includes(THEME.background));
  assert.ok(waitingPage('en', 'light', 'service').includes(LIGHT_THEME.background));
});

test('the service step is active first, the interface pending', () => {
  const html = waitingPage('en', 'dark', 'service');
  assert.match(html, /<li class="active">.*Starting the service…/);
  assert.match(html, /<li class="pending">.*Interface</);
  assert.match(html, /Starting Timon…/);
});

test('once the service is ready the interface is the step in progress', () => {
  const html = waitingPage('en', 'dark', 'interface');
  assert.match(html, /<li class="done">.*Service ready/);
  assert.match(html, /<li class="active">.*Starting the interface…/);
});

test('French copy follows the locale', () => {
  const html = waitingPage('fr-FR', 'dark', 'interface');
  assert.match(html, /Démarrage de Timon…/);
  assert.match(html, /Démarrage de l’interface…/);
  assert.match(html, /lang="fr"/);
});

test('a failed startup drops the steps and says so', () => {
  const html = waitingPage('en', 'dark', 'failed');
  assert.match(html, /Timon did not start\./);
  assert.doesNotMatch(html, /<li/);
});

test('the page runs no script and loads nothing remote', () => {
  const html = waitingPage('en', 'dark', 'interface');
  assert.doesNotMatch(html, /<script|src=|href=/);
  assert.match(html, /default-src 'none'/);
  assert.ok(waitingUrl('en', 'dark', 'interface').startsWith('data:text/html;charset=utf-8,'));
});

test('the handover of a first setup says Timon restarts, in both languages', () => {
  assert.match(waitingPage('en', 'dark', 'service', true), /Restarting Timon…/);
  assert.match(waitingPage('fr-FR', 'light', 'service', true), /Timon redémarre…/);
  assert.match(waitingPage('en', 'dark', 'interface', true), /handing over to its background service/);
  assert.doesNotMatch(waitingPage('en', 'dark', 'service'), /Restarting/);
});

test('a first launch waits in the onboarding look, its steps in the corner card', () => {
  for (const step of ['service', 'interface'] as const) {
    const html = waitingPage('fr-FR', 'light', step, false, true);
    assert.ok(html.includes(FIRST_RUN_THEME.light.background), 'the Timon background');
    assert.ok(!html.includes(LIGHT_THEME.background), 'not the product palette');
    assert.match(html, /radial-gradient/);
    assert.doesNotMatch(html, /<h1/, 'nothing in the centre');
    assert.match(html, /<aside class="card" role="status"[^>]*><p class="card-title">Démarrage de Timon…/, 'the steps sit in the card');
  }
  assert.ok(waitingPage('en', 'dark', 'service', false, true).includes(FIRST_RUN_THEME.dark.background));
});

test('the release check of a first launch takes the same look', () => {
  const html = waitingPage('en', 'dark', 'verifying', false, true);
  assert.ok(html.includes(FIRST_RUN_THEME.dark.background));
  assert.ok(!html.includes(THEME.background));
  assert.match(html, /<aside class="card"[^>]*>.*<li class="active">/s);
});

test('the steps never fill the window: a corner card, the centre empty', () => {
  for (const step of ['verifying', 'service', 'interface'] as const) {
    const html = waitingPage('en', 'dark', step);
    assert.match(html, /\.card\{position:fixed;bottom:16px;inset-inline-end:16px/);
    assert.doesNotMatch(html, /<main>/, step);
  }
});

test('a first launch keeps the restart sentence and the failure, in its own look', () => {
  const restart = waitingPage('en', 'dark', 'service', true, true);
  assert.match(restart, /<main><h1>Restarting Timon…/);
  assert.ok(restart.includes(FIRST_RUN_THEME.dark.background));
  const failed = waitingPage('en', 'dark', 'failed', false, true);
  assert.match(failed, /Timon did not start\./);
  assert.doesNotMatch(failed, /class="card"/);
  assert.ok(failed.includes(FIRST_RUN_THEME.dark.background));
  assert.doesNotMatch(waitingPage('en', 'dark', 'service', false, true), /<script|src=|href=/);
});

test('a later launch keeps its diagnostic, in its own palette', () => {
  assert.match(waitingPage('en', 'dark', 'interface'), /<li class="done">.*Service ready/);
  assert.ok(!waitingPage('en', 'dark', 'interface').includes(FIRST_RUN_THEME.dark.background));
});

test('after the app\'s own Windows update, the card goes on with the steps its progress window showed', async () => {
  const { UPDATE_STEPS, updateStepLabels } = await import('./update-steps.js');
  const html = waitingPage('en', 'dark', 'service', false, false, false, true);
  const labels = updateStepLabels('en');
  // Every step of the installer done, in the window's order, then the page's own two.
  const installed = UPDATE_STEPS.slice(0, UPDATE_STEPS.indexOf('service'));
  let at = 0;
  for (const [i] of installed.entries()) {
    const found = html.indexOf(`<li class="done"><span class="mark" aria-hidden="true"></span>${labels[i]!}</li>`, at);
    assert.ok(found > at, labels[i]);
    at = found;
  }
  assert.ok(html.indexOf('Starting the service…') > at);
  assert.match(html, /<p class="card-title">Finishing the update…<\/p>/);
  assert.doesNotMatch(html, /The first launch can take a moment/);
  // The same words as the watcher's window, in the person's language.
  assert.match(waitingPage('fr', 'dark', 'interface', false, false, false, true), /Décompression des fichiers[\s\S]*Démarrage de l’interface…/);
  // Without an update, nothing changes.
  assert.doesNotMatch(waitingPage('en', 'dark', 'service'), /Moving the files into place|Finishing the update/);
});

test('a window without a system title bar keeps a strip to move it by, and only then', () => {
  const frameless = waitingPage('en', 'dark', 'service', false, false, true);
  assert.match(frameless, /<div class="drag" aria-hidden="true"><\/div>/);
  assert.match(frameless, /\.drag\{[^}]*-webkit-app-region:drag/);
  assert.doesNotMatch(waitingPage('en', 'dark', 'service'), /class="drag"/);
  assert.ok(decodeURIComponent(waitingUrl('en', 'dark', 'failed', false, false, true)).includes('class="drag"'), 'the failure page too');
});

test('a window reopening on a chat keeps the place of its input area, empty, the card above it', () => {
  for (const scheme of ['dark', 'light'] as const) {
    for (const step of ['verifying', 'service', 'interface'] as const) {
      const html = waitingPage('en', scheme, step, false, false, true, false, true);
      assert.match(html, /<div class="composer" aria-hidden="true"><\/div>/, `${scheme} ${step}`);
      assert.match(html, /\.composer\{position:fixed;bottom:16px;[^}]*width:min\(768px,calc\(100vw - 32px\)\)/);
      assert.match(html, /\.card\{bottom:128px\}/, 'the card never covers it, in a small window either');
    }
  }
  // Nothing of the kind where the window does not open on a conversation.
  assert.doesNotMatch(waitingPage('en', 'dark', 'service'), /composer/);
  assert.doesNotMatch(waitingPage('en', 'dark', 'service', false, true, false, false, true), /composer/, 'the onboarding comes next');
  assert.doesNotMatch(waitingPage('en', 'dark', 'service', true, false, false, false, true), /class="composer"/, 'a restart');
  assert.doesNotMatch(waitingPage('en', 'dark', 'failed', false, false, false, false, true), /class="composer"/, 'a failure');
});

test('the early frame shows nothing private: no script, nothing remote, no text but its own steps', () => {
  for (const scheme of ['dark', 'light'] as const) {
    const html = waitingPage('en', scheme, 'verifying', false, false, true, false, true);
    assert.doesNotMatch(html, /<script|src=|href=|url\(/);
    // Every word on the page is the shell's own copy: the frame is built from the language and the colour scheme only.
    const text = html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean);
    assert.deepEqual(text, ['Timon', 'Starting Timon…', 'Checking the installation…', 'Service', 'Interface',
      text[5]!]);
    assert.match(text[5]!, /antivirus/);
  }
});

test('only the chat route draws the input area', async () => {
  const { isChatRoute } = await import('./waiting-page.js');
  assert.equal(isChatRoute('http://127.0.0.1:3100/chat?agent=sable&mission=m1'), true);
  assert.equal(isChatRoute('http://127.0.0.1:3100/'), false);
  assert.equal(isChatRoute('http://127.0.0.1:3100/chatter'), false);
  assert.equal(isChatRoute('not a url'), false);
});
