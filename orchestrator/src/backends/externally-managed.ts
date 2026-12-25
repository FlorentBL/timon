/**
 * "Managed outside Timon", per provider (ai-timon/timon#603): the CLI is installed
 * and signed in by someone else, typically under another system account behind a
 * launcher. Its files are then not in the daemon's home, so nothing read there
 * says anything about it: the sign-in state is asked from the CLI itself, and
 * Timon neither updates it nor signs it in.
 *
 * Off by default. The switch is a column of the backend's overlay, written through
 * the route that owns the provider's settings (`manage-routes.ts`).
 */
import type { ChildProcess } from 'node:child_process';
import { dbApi } from '../db.js';
import { getHost } from '../host/index.js';
import { killProcessTree } from '../host/kill-tree.js';
import { BUILTIN_DECLARATIONS } from './builtin-declarations.js';
import { cliLaunch, cliProbeEnv } from './cli-launch.js';
import { baseBackendId } from './instance-id.js';
import type { ProviderAuthStatus } from './provider-declarations.js';

const TIMEOUT_MS = 20_000;
const OUTPUT_CAP = 64 * 1024;

export function externallyManaged(backend: string): boolean {
  return dbApi.isBackendExternallyManaged(baseBackendId(backend));
}

/** What the last check of each backend answered: only the verdict, nothing the CLI printed. */
const last = new Map<string, ProviderAuthStatus>();

/** The last answer of the CLI, for the callers that cannot wait for one. */
export function lastExternalStatus(backend: string): ProviderAuthStatus | null {
  return last.get(baseBackendId(backend)) ?? null;
}

export function forgetExternalStatus(backend: string): void {
  last.delete(baseBackendId(backend));
}

type Run = { code: number | null; stdout: string };

/** `code: null`: the command could not start or did not end in time, so it answered nothing. */
function run(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Run> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = getHost().spawn(file, args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve({ code: null, stdout: '' });
      return;
    }
    let stdout = '';
    // Settles on the clock too: a launcher's child in another account cannot be
    // killed from here and would hold the pipe, so `close` may never come.
    const timer = setTimeout(() => {
      killProcessTree(child, process.platform);
      child.stdout?.destroy();
      resolve({ code: null, stdout: '' });
    }, timeoutMs);
    timer.unref();
    child.stdout?.on('data', (chunk: Buffer) => { if (stdout.length < OUTPUT_CAP) stdout += chunk.toString('utf8'); });
    child.on('error', () => { clearTimeout(timer); resolve({ code: null, stdout: '' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout }); });
  });
}

/** The declared JSON field, or the exit code: 0 signed in, 1 not. Anything else says nothing. */
function verdictOf({ code, stdout }: Run, jsonField: string | undefined): boolean | null {
  if (code !== 0 && code !== 1) return null;
  if (jsonField === undefined) return code === 0;
  try {
    const value = (JSON.parse(stdout) as Record<string, unknown> | null)?.[jsonField];
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Asks the configured CLI (the `host.binaries` pin first) with the status command
 * its provider declares. `null`: none is declared, or the CLI gave no answer;
 * never a guess, and never the provider's own reading of the daemon's home.
 */
export async function externalAuthStatus(backend: string, timeoutMs = TIMEOUT_MS): Promise<ProviderAuthStatus | null> {
  const id = baseBackendId(backend);
  const declared = BUILTIN_DECLARATIONS[id];
  const command = declared?.statusCommand;
  const name = declared?.binary?.names[0];
  let signedIn: boolean | null = null;
  if (command && name) {
    const host = {
      platform: process.platform,
      resolveBin: (bin: string) => { try { return getHost().bin(bin); } catch { return null; } },
    };
    try {
      const path = host.resolveBin(name);
      if (path) {
        const launch = cliLaunch(name, command.args, cliProbeEnv(host.platform), host);
        // The resolved path, unless an interpreter already carries it in its arguments.
        signedIn = verdictOf(await run(launch.interpreted ? launch.file : path, launch.args, launch.env, timeoutMs), command.jsonField);
      }
    } catch {
      signedIn = null;
    }
  }
  if (signedIn === null) {
    last.delete(id);
    return null;
  }
  const status: ProviderAuthStatus = {
    ok: signedIn,
    detail: signedIn ? 'Signed in, as the CLI reports it' : 'Not signed in, as the CLI reports it',
    signInCommand: null,
  };
  last.set(id, status);
  return status;
}
