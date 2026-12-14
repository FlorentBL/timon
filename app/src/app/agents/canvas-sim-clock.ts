import { timer, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum, type Timer } from 'd3';

/** The rate the canvas's forces were tuned at: the trail behind a dragged node is measured in ticks. */
export const SIM_TICKS_PER_SECOND = 60;
const STEP_MS = 1000 / SIM_TICKS_PER_SECOND;
/** A long frame catches up this many ticks at most, so a stall never turns into a burst. */
const MAX_CATCH_UP = 4;

/**
 * Runs a d3 force simulation at a fixed number of ticks per second instead of
 * one tick per painted frame. d3 advances once per `requestAnimationFrame`:
 * at 60 Hz the sub-tree of a dragged node trails far behind it and fans out
 * the other way, at 144 or 240 Hz the same springs settle two to four times
 * sooner in wall time and the block follows almost rigidly. Measured on the
 * same build, a fast drag stretched the links to twice their length at 60 Hz
 * and to 1.2 times at 144 Hz. Counting ticks from the clock keeps the trail of
 * a 60 Hz screen on every screen, and a slow frame catches up instead of
 * slowing the motion down.
 *
 * Takes over `restart` and `stop`: the callers keep driving the simulation as
 * before. `onTick` replaces `sim.on('tick')`, called once per frame that
 * advanced.
 */
export function fixedRateTicks<N extends SimulationNodeDatum, L extends SimulationLinkDatum<N>>(
  sim: Simulation<N, L>,
  onTick: () => void,
): void {
  // d3 starts its own clock when the simulation is created.
  sim.stop();
  let clock: Timer | null = null;
  let last = 0;
  let debt = 0;
  const halt = () => {
    clock?.stop();
    clock = null;
  };
  const step = (elapsed: number) => {
    debt += elapsed - last;
    last = elapsed;
    let steps = 0;
    let settled = false;
    // As d3's own step: tick first, then stop once alpha fell under its floor
    // (a drag restarts from a settled alpha and must still get going).
    while (debt >= STEP_MS && steps < MAX_CATCH_UP) {
      sim.tick();
      debt -= STEP_MS;
      steps += 1;
      if (sim.alpha() < sim.alphaMin()) { settled = true; break; }
    }
    if (steps === MAX_CATCH_UP) debt = Math.min(debt, STEP_MS);
    if (steps) onTick();
    if (settled) halt();
  };
  sim.restart = () => {
    if (!clock) {
      last = 0;
      // A restart answers a gesture: the first frame moves at once.
      debt = STEP_MS;
      clock = timer(step);
    }
    return sim;
  };
  sim.stop = () => {
    halt();
    return sim;
  };
}
