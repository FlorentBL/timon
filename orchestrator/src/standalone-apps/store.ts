/**
 * The standalone apps installed on this daemon, kept in one JSON file under
 * the Timon home (`standalone-apps.json`): for each, its id, plugin, owner,
 * name, logo and dates. Not the settings table: that table is read whole
 * whenever a setting resolves, and logos would ride along every read.
 *
 * Writes are synchronous and go through a temporary file renamed over the
 * old one, so a crash leaves the previous list or the new one, never half of
 * one. A file that cannot be read is set aside (`.corrupt-<time>`) before the
 * next write instead of being overwritten: the apps it lists are lost to the
 * daemon, not to the person who can still read the file.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { STANDALONE_APPS_FILE } from '../paths.js';
import { STANDALONE_APP_ID_RE, newStandaloneAppId } from './format.js';

/** An app as stored. `logo` is a checked `data:` URL, or `null` when none could be read. */
export type StandaloneApp = {
  id: string;
  pluginId: string;
  ownerUserId: string;
  name: string;
  logo: string | null;
  createdAt: number;
  updatedAt: number;
};

/** At most this many apps per account: each one is a launcher on that person's systems. */
export const STANDALONE_APPS_PER_OWNER_MAX = 32;

const StoredAppSchema = z.object({
  id: z.string().regex(STANDALONE_APP_ID_RE),
  pluginId: z.string().min(1).max(214),
  ownerUserId: z.string().min(1).max(200),
  name: z.string().min(1).max(256),
  logo: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
const StoredFileSchema = z.object({ version: z.literal(1), apps: z.array(StoredAppSchema) });

/** Two names a launcher folder would mix up: Windows and macOS disks ignore letter case. */
export function sameAppName(a: string, b: string): boolean {
  return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
}

export class StandaloneAppStore {
  private corrupt = false;
  private tmpSeq = 0;

  constructor(private readonly file: string = STANDALONE_APPS_FILE, private readonly now: () => number = Date.now) {}

  list(): StandaloneApp[] {
    return this.read();
  }

  get(id: string): StandaloneApp | null {
    return this.read().find((app) => app.id === id) ?? null;
  }

  ownedBy(ownerUserId: string): StandaloneApp[] {
    return this.read().filter((app) => app.ownerUserId === ownerUserId);
  }

  create(input: { pluginId: string; ownerUserId: string; name: string; logo: string | null }): StandaloneApp {
    const apps = this.read();
    const taken = new Set(apps.map((app) => app.id));
    let id = newStandaloneAppId();
    while (taken.has(id)) id = newStandaloneAppId();
    const at = this.now();
    const app: StandaloneApp = { id, ...input, name: input.name.normalize('NFC'), createdAt: at, updatedAt: at };
    this.write([...apps, app]);
    return app;
  }

  update(id: string, patch: { name?: string; logo?: string | null }): StandaloneApp | null {
    const apps = this.read();
    const index = apps.findIndex((app) => app.id === id);
    const current = apps[index];
    if (!current) return null;
    const next: StandaloneApp = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name.normalize('NFC') } : {}),
      ...(patch.logo !== undefined ? { logo: patch.logo } : {}),
      updatedAt: Math.max(this.now(), current.updatedAt),
    };
    apps[index] = next;
    this.write(apps);
    return next;
  }

  remove(id: string): StandaloneApp | null {
    const apps = this.read();
    const found = apps.find((app) => app.id === id) ?? null;
    if (found) this.write(apps.filter((app) => app.id !== id));
    return found;
  }

  private read(): StandaloneApp[] {
    if (!existsSync(this.file)) return [];
    try {
      const parsed = StoredFileSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      if (parsed.success) {
        this.corrupt = false;
        return parsed.data.apps;
      }
    } catch { /* unreadable: same answer as invalid */ }
    if (!this.corrupt) console.warn('[standalone-apps] the list of apps cannot be read; it is set aside at the next change');
    this.corrupt = true;
    return [];
  }

  private write(apps: readonly StandaloneApp[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    if (this.corrupt && existsSync(this.file)) renameSync(this.file, `${this.file}.corrupt-${this.now()}`);
    this.corrupt = false;
    const tmp = `${this.file}.tmp-${process.pid}-${this.tmpSeq++}`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, apps })}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
