/**
 * `wait_for`, the part that needs no system: the matching rules and the polling loop. They are what the
 * service runs when the macOS helper is absent (and on Windows and Linux), and what the helper's Swift
 * code mirrors, so both answer the same way. Pure: the clock and the sleep are injected.
 */
import { createHash } from 'node:crypto';
import type { A11yRawNode } from './computer-use-a11y.js';
import type { AppIdentity } from './computer-use-windows.js';

/** How often the fallback looks. The helper polls faster inside: each look here is a system call. */
export const WAIT_FOR_POLL_MS = 150;
/** A tree read is slower than a window list: it is not repeated faster than this. */
export const WAIT_FOR_ELEMENT_POLL_MS = 300;

const fold = (text: string): string => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Whether `haystack` holds `needle`, case and accents ignored. An empty needle matches nothing. */
export function textMatches(haystack: string, needle: string): boolean {
  const wanted = fold(needle.trim());
  return wanted !== '' && fold(haystack).includes(wanted);
}

/** Whether an application is the one named: its name, executable or bundle identifier, whole, case ignored; ".app" optional. */
export function appMatches(app: AppIdentity | null | undefined, wanted: string): boolean {
  if (!app) return false;
  const name = fold(wanted.trim().replace(/\.app$/i, ''));
  return name !== '' && [app.name, app.exe, app.bundle].some((candidate) => !!candidate && fold(candidate.trim().replace(/\.app$/i, '')) === name);
}

/** The first node that carries the query itself in its name, value or role (a tree answer also holds the ancestors of a match). */
export function firstElementMatching(nodes: readonly A11yRawNode[], query: string): A11yRawNode | undefined {
  return nodes.find((node) => [node.name, node.value ?? '', node.role].some((text) => textMatches(text, query)));
}

/** A short digest of a capture: equal digests are the same picture. Never sent to the model. */
export function pictureDigest(picture: Buffer): string {
  return createHash('sha1').update(picture).digest('hex');
}

export interface PollClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface PollOutcome<T> {
  /** What the probe found, or null at the deadline. */
  found: T | null;
  waitedMs: number;
}

/**
 * Runs `probe` until it finds something or `timeoutMs` has passed. The probe runs at least once, so a
 * timeout of 0 is a plain check, and a last look is taken at the deadline rather than a sleep past it.
 * `interrupted` is checked between looks: a stop pressed by the user ends the wait with its own error.
 */
export async function pollUntil<T>(
  clock: PollClock, timeoutMs: number, intervalMs: number, probe: () => Promise<T | null>, interrupted: () => void = () => {},
): Promise<PollOutcome<T>> {
  const started = clock.now();
  for (;;) {
    interrupted();
    const found = await probe();
    const waitedMs = Math.max(0, clock.now() - started);
    if (found !== null) return { found, waitedMs };
    const left = timeoutMs - waitedMs;
    if (left <= 0) return { found: null, waitedMs };
    await clock.sleep(Math.min(intervalMs, left));
  }
}
