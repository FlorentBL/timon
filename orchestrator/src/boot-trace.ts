/**
 * One `[boot-trace]` line per step of the daemon's start, in milliseconds since
 * the process started (`performance.now()` counts from it). On a slow start the
 * daemon log alone then says which step held it back, on every OS, with no tool.
 *
 * No import beyond Node: `log-boot.ts` and `home-permissions-boot.ts` use it, and
 * their closure must stay free of SQLite.
 */
import { performance } from 'node:perf_hooks';

export function bootTraceLine(step: string, at: number = performance.now()): string {
  return `[boot-trace] +${Math.round(at)} ms ${step}`;
}

export function traceBootStep(step: string, at?: number): void {
  console.log(bootTraceLine(step, at));
}
