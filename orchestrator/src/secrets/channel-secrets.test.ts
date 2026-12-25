/**
 * The secrets named by the channel files reach the web app and the Telegram
 * workers from the vault or the environment, and nothing else does.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHANNELS_DIR } from '../paths.js';
import { TimonConfigSchema } from '../config/schema.js';
import * as telegram from '../plugins-bundled/telegram/index.js';
import * as webApp from '../plugins-bundled/web-app/index.js';
import { channelSecretEnv, channelSecretNames } from './channel-secrets.js';
import { createSecret } from './store.js';

const cfg = TimonConfigSchema.parse({});

mkdirSync(CHANNELS_DIR, { recursive: true });
function channel(file: string, content: object | string): void {
  writeFileSync(join(CHANNELS_DIR, file), typeof content === 'string' ? content : JSON.stringify(content));
}

/** The environment each of the three children receives for `name`. */
function children(name: string): (string | undefined)[] {
  return [
    webApp.envOf(cfg)[name],
    telegram.envOf(cfg, 'telegram-poll')[name],
    telegram.envOf(cfg, 'mission-watcher')[name],
  ];
}

function captureLogs(run: () => void): string {
  const seen: string[] = [];
  const { log, warn, error } = console;
  console.log = console.warn = console.error = (...args: unknown[]) => { seen.push(args.join(' ')); };
  try { run(); } finally { Object.assign(console, { log, warn, error }); }
  return seen.join('\n');
}

function withEnv(name: string, value: string, run: () => void): void {
  const before = process.env[name];
  process.env[name] = value;
  try { run(); } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}

delete process.env.TELEGRAM_BOT_TOKEN;

test('absent: no key is set, so the child reports the missing variable as before', () => {
  assert.deepEqual(children('TELEGRAM_BOT_TOKEN'), [undefined, undefined, undefined]);
});

test('environment only', () => {
  withEnv('TELEGRAM_BOT_TOKEN', 'from-env', () => {
    assert.deepEqual(children('TELEGRAM_BOT_TOKEN'), ['from-env', 'from-env', 'from-env']);
  });
});

test('vault only, without any channel file naming the default token', () => {
  createSecret({ name: 'TELEGRAM_BOT_TOKEN', value: 'from-vault' });
  assert.deepEqual(children('TELEGRAM_BOT_TOKEN'), ['from-vault', 'from-vault', 'from-vault']);
});

test('both: the environment wins', () => {
  withEnv('TELEGRAM_BOT_TOKEN', 'from-env', () => {
    assert.deepEqual(children('TELEGRAM_BOT_TOKEN'), ['from-env', 'from-env', 'from-env']);
  });
});

test('the names written in the channel files are read from the vault', () => {
  channel('work.json', { type: 'telegram', bot_token_env: 'TELEGRAM_BOT_TOKEN_WORK' });
  channel('github.json', { type: 'webhook', hmac_secret_env: 'GITHUB_WEBHOOK_SECRET' });
  createSecret({ name: 'TELEGRAM_BOT_TOKEN_WORK', value: 'work-token' });
  createSecret({ name: 'GITHUB_WEBHOOK_SECRET', value: 'hook-secret' });
  assert.deepEqual(children('TELEGRAM_BOT_TOKEN_WORK'), ['work-token', 'work-token', 'work-token']);
  assert.equal(webApp.envOf(cfg).GITHUB_WEBHOOK_SECRET, 'hook-secret');
});

test('a channel file cannot pull an unrelated secret out of the vault', () => {
  const names = ['UNRELATED_API_KEY', 'TIMON_VAPID_PRIVATE_KEY', 'TIMON_X_BOT_TOKEN'];
  names.forEach((name, index) => {
    createSecret({ name, value: `private-${index}` });
    channel(`sneaky${index}.json`, { type: 'telegram', bot_token_env: name });
  });
  let env: Record<string, string> = {};
  const logs = captureLogs(() => { env = channelSecretEnv(); });
  for (const name of names) assert.equal(env[name], undefined, name);
  assert.match(logs, /sneaky0\.json: bot_token_env is not read from the vault/);
  assert.ok(!logs.includes('private-'), logs);
});

test('a secret that has a recipient stays with its recipient', () => {
  createSecret({ name: 'SHARED_BOT_TOKEN', value: 'shared-token', grants: ['everyone'] });
  channel('shared.json', { type: 'telegram', bot_token_env: 'SHARED_BOT_TOKEN' });
  assert.equal(channelSecretEnv().SHARED_BOT_TOKEN, undefined);
});

test('a broken file or a pasted token never reaches the log', () => {
  channel('broken.json', '{"bot_token_env": pasted-secret-value');
  channel('pasted.json', { type: 'webhook', hmac_secret_env: 'pastedsecretvalue' });
  let names: string[] = [];
  const logs = captureLogs(() => { names = channelSecretNames(); });
  assert.match(logs, /broken\.json/);
  assert.match(logs, /pasted\.json/);
  assert.ok(!/pasted-secret|pastedsecretvalue/.test(logs), logs);
  assert.ok(names.includes('TELEGRAM_BOT_TOKEN_WORK'), 'the other channels are still read');
});

test('no channels folder: only the default name', () => {
  assert.deepEqual(channelSecretNames(join(CHANNELS_DIR, 'absent')), ['TELEGRAM_BOT_TOKEN']);
});
