/**
 * Reading a `.env` the operator pastes or picks, for the import dialog of the
 * Secrets page. Same rules as the daemon's `parseEnvFile`
 * (`orchestrator/src/secrets.ts`), so a file reads the same on both sides:
 * empty lines and `#` comments skipped, an `export ` prefix dropped, one pair
 * of single or double quotes taken off, a `#` inside a value kept. No
 * interpolation, no multi-line value.
 *
 * Unlike the daemon, a line it cannot take is reported rather than skipped:
 * the operator should see why `api_key=…` did not come in. Pure, no React.
 */

import { SECRET_NAME_RE } from './secrets';

export type DotenvProblem = 'name' | 'empty' | 'exists' | 'repeated';

export type DotenvEntry = {
  name: string;
  value: string;
  /** 1-based line of the file, for the operator to find it. */
  line: number;
  /** Why it cannot be imported as is, or null when it can. */
  problem: DotenvProblem | null;
};

/**
 * One entry per `NAME=value` line. A name already in the vault is `exists`
 * (its sheet replaces a value; an import never does it silently); a name the
 * file repeats keeps its last line, as the daemon does, the earlier ones
 * `repeated`.
 */
export function parseDotenv(raw: string, existing: ReadonlySet<string> = new Set()): DotenvEntry[] {
  const out: DotenvEntry[] = [];
  const lines = raw.replace(/^﻿/, '').split(/\r?\n/);
  lines.forEach((text, index) => {
    let trimmed = text.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    if (trimmed.startsWith('export ')) trimmed = trimmed.slice(7).trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) return;
    const name = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    const problem: DotenvProblem | null = !SECRET_NAME_RE.test(name)
      ? 'name'
      : value.length === 0
        ? 'empty'
        : existing.has(name)
          ? 'exists'
          : null;
    out.push({ name, value, line: index + 1, problem });
  });
  const last = new Map<string, number>();
  out.forEach((entry, i) => last.set(entry.name, i));
  return out.map((entry, i) => (last.get(entry.name) !== i && entry.problem === null ? { ...entry, problem: 'repeated' } : entry));
}

/** The entries an import takes by default: every one without a problem. */
export function importable(entries: readonly DotenvEntry[]): DotenvEntry[] {
  return entries.filter((e) => e.problem === null);
}
