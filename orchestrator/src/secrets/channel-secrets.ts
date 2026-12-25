/**
 * The secrets the configured channels name, for the processes that serve them
 * (the web app and the Telegram workers).
 *
 * A channel file is free text, so it must not be a way to copy any secret of
 * the vault into a child's environment. Two limits apply:
 *  - the name has to read like a channel credential (a bot token, an HMAC or
 *    webhook secret) and cannot be one of Timon's own `TIMON_*` keys;
 *  - `daemonSecret` only opens a vault secret that has no recipient.
 * The environment is not affected: the children inherit it whatever the name.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHANNELS_DIR } from '../paths.js';
import { daemonSecretEnv } from './daemon-secret.js';

const CHANNEL_SECRET_NAME = /^(?!TIMON_)(?:[A-Z0-9_]*_)?(?:BOT_TOKEN|HMAC_SECRET|WEBHOOK_SECRET)(?:_[A-Z0-9_]*)?$/i;

const DEFAULT_NAME = 'TELEGRAM_BOT_TOKEN';

/** The two fields of a channel file that name the secret of its transport. */
const NAME_FIELDS = ['bot_token_env', 'hmac_secret_env'] as const;

export function channelSecretNames(dir: string = CHANNELS_DIR): string[] {
  const names = new Set([DEFAULT_NAME]);
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.json'));
  } catch {
    return [...names];
  }
  for (const file of files) {
    let channel: Record<string, unknown>;
    try {
      channel = { ...JSON.parse(readFileSync(join(dir, file), 'utf8')) };
    } catch {
      // The parser's message quotes the file, which may hold a pasted token.
      console.warn(`[channels] ${file} is not readable JSON: its secret is not read from the vault`);
      continue;
    }
    for (const field of NAME_FIELDS) {
      const name = channel[field];
      if (typeof name !== 'string' || !name) continue;
      if (CHANNEL_SECRET_NAME.test(name)) names.add(name);
      else if (!process.env[name]) {
        // The value is not logged: someone may have pasted the secret itself there.
        console.warn(`[channels] ${file}: ${field} is not read from the vault. Use a name with BOT_TOKEN, `
          + 'HMAC_SECRET or WEBHOOK_SECRET (not starting with TIMON_), or set it in the environment');
      }
    }
  }
  return [...names];
}

export function channelSecretEnv(dir: string = CHANNELS_DIR): Record<string, string> {
  return daemonSecretEnv(channelSecretNames(dir));
}
