/**
 * Who may act on what at the same time: the exclusion between agents that use the computer at once.
 *
 * A command names the resources it needs (a window, the real screen, an application being launched) and
 * gets them all together or waits. Two commands conflict when they name the same resource; `ALL` conflicts
 * with everything (a person's gesture that changes the engine or the grants). Waiters are served in order,
 * but a waiter that conflicts with nobody ahead of it does not wait behind them: two agents on two windows
 * pass each other, two on one window take turns.
 *
 * A command holds one set at a time: to need more, it lets go of what it holds and asks for the larger set.
 * Nothing is ever waited for while something is held, so no two commands can wait for each other.
 */

/** Every resource at once. */
export const ALL = '*';
/** The person's real pointer, keyboard and focus. */
export const SCREEN = 'screen';
export const windowLock = (id: string): string => `window:${id}`;
export const appLock = (name: string): string => `app:${name.toLowerCase()}`;

function conflicts(a: readonly string[], b: readonly string[]): boolean {
  for (const x of a) for (const y of b) if (x === y || x === ALL || y === ALL) return true;
  return false;
}

interface Waiter { keys: readonly string[]; grant: () => void }

export class ComputerLocks {
  private readonly held = new Set<readonly string[]>();
  private readonly waiting: Waiter[] = [];

  /** Resolves with the function that lets the set go, once no other command holds any of it. */
  acquire(keys: readonly string[]): Promise<() => void> {
    return new Promise((resolve) => {
      const set = [...keys];
      const release = (): void => {
        if (!this.held.delete(set)) return;
        this.pump();
      };
      this.waiting.push({ keys: set, grant: () => { this.held.add(set); resolve(release); } });
      this.pump();
    });
  }

  /** How many sets are held now (tests). */
  get busy(): number { return this.held.size; }

  private pump(): void {
    const ahead: Array<readonly string[]> = [];
    for (let i = 0; i < this.waiting.length;) {
      const waiter = this.waiting[i]!;
      const blocked = [...this.held].some((set) => conflicts(set, waiter.keys)) || ahead.some((set) => conflicts(set, waiter.keys));
      if (blocked) { ahead.push(waiter.keys); i++; continue; }
      this.waiting.splice(i, 1);
      waiter.grant();
    }
  }
}

/** The resources one command holds: at most one set, widened by letting go and asking again. */
export class ComputerLease {
  private keys: string[] = [];
  private release: (() => void) | null = null;

  constructor(private readonly locks: ComputerLocks) {}

  /** Holds `keys` as well as what is held already; returns at once when they are held. */
  async hold(keys: readonly string[]): Promise<void> {
    if (keys.every((key) => this.keys.includes(key))) return;
    const wanted = [...new Set([...this.keys, ...keys])];
    this.drop();
    this.release = await this.locks.acquire(wanted);
    this.keys = wanted;
  }

  drop(): void {
    const release = this.release;
    this.release = null;
    this.keys = [];
    release?.();
  }
}
