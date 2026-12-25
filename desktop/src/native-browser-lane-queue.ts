/**
 * One command at a time per browser lane: the highest rank waiting goes next, in arrival order
 * within a rank. The running command is never interrupted, so a gesture always finishes.
 */

interface Turn { rank: () => number; grant: () => void }

export class BrowserLaneQueue {
  private running: Turn | null = null;
  private readonly waiting: Turn[] = [];
  private readonly drains: Array<() => void> = [];

  get idle(): boolean { return !this.running && !this.waiting.length; }

  /**
   * `granted` resolves when the command's turn comes. `done` ends the turn, or gives up a place
   * still waiting: the caller always calls it, once it no longer holds the lane.
   * The rank is read when a turn is handed out, as it may change while the command waits.
   */
  enter(rank: () => number): { granted: Promise<void>; done: () => void } {
    let grant!: () => void;
    const granted = new Promise<void>((resolve) => { grant = resolve; });
    const turn: Turn = { rank, grant };
    this.waiting.push(turn);
    this.advance();
    return {
      granted,
      done: () => {
        const at = this.waiting.indexOf(turn);
        if (at >= 0) this.waiting.splice(at, 1);
        else if (this.running === turn) this.running = null;
        this.advance();
      },
    };
  }

  /** Resolves once nothing runs and nothing waits. */
  drained(): Promise<void> {
    return this.idle ? Promise.resolve() : new Promise((resolve) => { this.drains.push(resolve); });
  }

  private advance(): void {
    if (!this.running) {
      let next = 0;
      for (let index = 1; index < this.waiting.length; index++) {
        if (this.waiting[index]!.rank() > this.waiting[next]!.rank()) next = index;
      }
      this.running = this.waiting.splice(next, 1)[0] ?? null;
      this.running?.grant();
    }
    if (this.idle) for (const resolve of this.drains.splice(0)) resolve();
  }
}
