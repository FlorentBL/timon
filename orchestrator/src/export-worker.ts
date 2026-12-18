/**
 * Fork entry point of the export started from Settings (`POST /api/admin/export`).
 * The copy, the `VACUUM INTO` and the compression ran on the daemon's thread,
 * which answered nothing for as long as they took. Here they run beside it, as
 * the nightly backup does (`backup-worker.ts`): no daemon database module, the
 * databases are copied from read-only snapshots.
 */
import { renameSync, rmSync } from 'node:fs';
import { loadConfig, setConfig } from './config/load.js';
import { exportTimon, retryBusy, type ExportResult } from './export.js';

/**
 * `partial` is chosen by the daemon, which removes it when the worker ends
 * without proof: a killed worker cannot clean up after itself.
 */
export type ExportRequest = { out: string; partial: string; withArchive: boolean; profile: string; tarPin: string | null };

export type ExportReply =
  | { state: 'done'; result: ExportResult }
  | { state: 'failed'; message: string };

function run(request: ExportRequest): ExportReply {
  const cfg = loadConfig(undefined, { readonly: true });
  // The daemon's binary pin, not a fresh read: the same `tar` as before.
  cfg.host.binaries.tar = request.tarPin;
  setConfig(cfg);
  // Written beside its final name, then renamed: an export that fails halfway,
  // or a worker that dies, never leaves a broken archive in place of a good one.
  const { partial } = request;
  try {
    const result = exportTimon({ out: partial, withArchive: request.withArchive, profile: request.profile });
    // Windows briefly locks a fresh file (antivirus, indexer): retried, not failed.
    retryBusy(() => renameSync(partial, request.out));
    return { state: 'done', result: { ...result, out: request.out } };
  } catch (err) {
    rmSync(partial, { force: true });
    return { state: 'failed', message: (err as Error).message };
  }
}

if (process.send) {
  process.umask(0o077);
  process.once('message', (request: ExportRequest) => {
    let reply: ExportReply;
    try { reply = run(request); }
    catch (err) { reply = { state: 'failed', message: (err as Error).message }; }
    if (process.connected) process.send!(reply, () => { if (process.connected) process.disconnect!(); });
  });
}
