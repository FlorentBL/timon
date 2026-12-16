/**
 * `daemonSecret(name)`: how the daemon reads a credential that is its own
 * (`TIMON_VAPID_PRIVATE_KEY`, `TELEGRAM_BOT_TOKEN`, `TIMON_REMOTE_MASTER`).
 *
 * Order, from the strongest to the last resort:
 *  1. the process environment: systemd, compose and the shell keep forcing a
 *     value, as everywhere else in Timon;
 *  2. the vault: a secret of that name with NO recipient, which is exactly
 *     what the import of `secrets.env` creates — it belongs to the daemon alone;
 *  3. `~/.timon/secrets.env`, with a warning in the journal (the name only).
 *
 * Step 3 disappears once the file is deleted from the Secrets page
 * (`DELETE /api/secrets/source-file`).
 */
import { readFileSync } from 'node:fs';
import { dbApi } from '../db.js';
import { portablePath } from '../paths.js';
import { SECRETS_FILE, parseEnvFile } from '../secrets.js';
import { vaultEnabled } from './availability.js';
import { readSecretValue } from './store.js';

const warned = new Set<string>();

/** Test seam: the warning is once per name and per process. */
export function resetDaemonSecretWarnings(): void {
  warned.clear();
}

function fromVault(name: string): string {
  if (!vaultEnabled()) return '';
  for (const row of dbApi.getSecretsByName(name)) {
    if (row.grants.length > 0) continue;
    try {
      const value = readSecretValue(row.id).trim();
      if (value) return value;
    } catch { /* sealed under a key nobody holds any more: try the next row */ }
  }
  return '';
}

function fromFile(name: string, file: string): string {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const value = (parseEnvFile(raw)[name] ?? '').trim();
  if (value && !warned.has(name)) {
    warned.add(name);
    console.warn(
      `[secrets] ${name} was read from ${portablePath(file)}: import it into the vault`
      + ' (Secrets page) and delete the file',
    );
  }
  return value;
}

export function daemonSecret(name: string, file: string = SECRETS_FILE): string {
  const env = process.env[name]?.trim();
  if (env) return env;
  return fromVault(name) || fromFile(name, file);
}

/**
 * The named credentials the daemon hands to a worker it supervises (the
 * Telegram poller, the web app): only those that resolve, so a missing one
 * leaves the child's environment exactly as it was.
 */
export function daemonSecretEnv(names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    let value = '';
    try { value = daemonSecret(name); } catch { /* a vault that cannot answer must not stop a worker from starting */ }
    if (value) out[name] = value;
  }
  return out;
}
