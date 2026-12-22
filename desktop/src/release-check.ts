import { Worker } from 'node:worker_threads';
import type { ReleaseCheckStats } from '../scripts/release-integrity.mjs';

/** What `verifyRelease` returns once the signed inventory matches the files. */
export type ReleaseManifest = { version: number; files: Record<string, string> };
/** The worker's verdict, with what it cost. */
export type CheckedRelease = { manifest: ReleaseManifest; stats: Partial<ReleaseCheckStats> };

/** The desktop log's line: where a slow check spent its time (inventory, reads, hashing). */
export function describeCheck(elapsedMs: number, stats: Partial<ReleaseCheckStats> | null): string {
  const line = `release check: ${Math.round(elapsedMs)} ms`;
  if (!stats || stats.files === undefined) return line;
  const mib = ((stats.bytes ?? 0) / (1024 * 1024)).toFixed(1);
  const ms = (value: number | undefined) => `${Math.round(value ?? 0)} ms`;
  return `${line} (${stats.files} files, ${mib} MiB: inventory ${ms(stats.inventoryMs)}, reads ${ms(stats.readMs)} of which hashing ${ms(stats.hashMs)})`;
}

const WORKER_URL = new URL('../scripts/release-integrity-worker.mjs', import.meta.url);

/**
 * `verifyReleaseAsync` in a worker thread: the checks of `verifyRelease`, the
 * same files, the same verdict, but the main thread stays free to paint a
 * window, and the files are read concurrently, which an antivirus scanning
 * each one at its first opening needs (`RELEASE_READS_IN_FLIGHT`). A failure
 * keeps the message `verifyRelease` throws, so the startup dialog is unchanged.
 */
export function verifyReleaseInWorker(root: string, publicKey: string, script: URL = WORKER_URL): Promise<CheckedRelease> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(script, { workerData: { root, publicKey } });
    worker.once('message', (checked: CheckedRelease) => { settled = true; resolve(checked); });
    worker.once('error', (error) => { settled = true; reject(error); });
    // An exit with neither verdict (killed, out of memory) must not pass for a verified release.
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`The release check stopped before its verdict (exit code ${code}).`));
    });
  });
}
