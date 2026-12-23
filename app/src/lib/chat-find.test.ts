import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatFindKey, chatMatches, matchIndex } from './chat-find';

const key = (k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}, platform: 'mac' | 'windows' | 'other' = 'other') =>
  chatFindKey({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods }, platform);

test('opening takes the platform’s own modifier: Ctrl+F on a Mac stays with the text field', () => {
  assert.equal(key('f', { metaKey: true }, 'mac'), 'open');
  assert.equal(key('f', { ctrlKey: true }, 'mac'), null);
  assert.equal(key('f', { ctrlKey: true, metaKey: true }, 'mac'), null);
  assert.equal(key('f', { ctrlKey: true }, 'windows'), 'open');
  assert.equal(key('f', { metaKey: true }, 'windows'), null);
  assert.equal(key('F3', {}, 'mac'), 'next');
});

test('Ctrl+F opens, F3 goes to the next match, Shift+F3 to the previous; the rest is the browser’s', () => {
  assert.equal(key('f', { ctrlKey: true }), 'open');
  assert.equal(key('F', { ctrlKey: true }), 'open');
  assert.equal(key('F3'), 'next');
  assert.equal(key('F3', { shiftKey: true }), 'previous');
  assert.equal(key('f'), null);
  assert.equal(key('f', { ctrlKey: true, shiftKey: true }), null);
  assert.equal(key('f', { ctrlKey: true, altKey: true }), null);
  assert.equal(key('F3', { ctrlKey: true }), null);
});

test('matches are listed in thread order, ranked inside their message, and keep their name as the thread grows', async () => {
  const { JSDOM } = await import('jsdom');
  const doc = new JSDOM('').window.document;
  const textOf = (message: { id: string; html: string }) => {
    const root = doc.createElement('div');
    root.innerHTML = message.html;
    return root;
  };
  const thread = [
    { id: 'a', html: '<p>Total, then <strong>to</strong>tal again</p>' },
    { id: 'b', html: '<p>nothing</p>' },
    { id: 'c', html: '<ul><li>tot</li><li>al</li></ul>' },
  ];
  const found = chatMatches(thread, 'total', textOf);
  assert.deepEqual(found, [{ id: 'a', n: 0 }, { id: 'a', n: 1 }], 'two list items side by side are not one word');
  const grown = chatMatches([{ id: 'z', html: '<p>total</p>' }, ...thread, { id: 'd', html: '<p>total</p>' }], 'total', textOf);
  assert.equal(matchIndex(grown, found[1]!), 2);
  assert.deepEqual(chatMatches(thread, '  ', textOf), []);
  assert.equal(matchIndex(found, null), -1);
});
