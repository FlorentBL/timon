const READ_TTL_MS = 5_000;
const MAX_ENTRIES = 128;
let generation = 0;

/** Refs are shared across linked worktrees and projects may alias a repo. */
export function invalidateGitReads(): void {
  generation++;
}

export class GitReadCache<T> {
  private readonly entries = new Map<string, { generation: number; expires: number; result: Promise<T> }>();

  read(key: string, load: () => Promise<T>, cacheable: (value: T) => boolean): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.generation === generation && hit.expires > now) return hit.result;

    const result = load();
    const entry = { generation, expires: Infinity, result };
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    const forget = () => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    };
    void result.then((value) => {
      if (cacheable(value)) entry.expires = Date.now() + READ_TTL_MS;
      else forget();
    }, forget);
    return result;
  }
}
