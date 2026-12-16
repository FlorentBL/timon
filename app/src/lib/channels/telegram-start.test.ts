// french-ok-file: the French welcome text under test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isStartCommand, welcomeText } from './telegram-start';
import type { TelegramMessage } from './telegram-api';

const msg = (text?: string, extra: Partial<TelegramMessage> = {}): TelegramMessage =>
  ({ message_id: 1, chat: { id: 1 }, date: 0, text, ...extra });

test('/start in all its forms is recognised', () => {
  for (const t of ['/start', ' /start ', '/start abc123', '/start@my_bot', '/start@my_bot payload']) {
    assert.equal(isStartCommand(msg(t)), true, t);
  }
});

test('other messages and commands are not', () => {
  for (const t of ['/stop', '/starting', '/startx', 'hello /start', '/help', '', undefined]) {
    assert.equal(isStartCommand(msg(t)), false, String(t));
  }
  assert.equal(isStartCommand(msg('/start', { photo: [{ file_id: 'x' }] })), false);
});

test('the welcome follows the language, English by default', () => {
  assert.match(welcomeText('fr-FR'), /Bonjour/);
  assert.match(welcomeText('xx'), /Hello/);
  assert.match(welcomeText(undefined), /Hello/);
});
