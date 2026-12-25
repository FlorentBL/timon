/**
 * Circuit breaker on a mission that repeats the same tool call to no effect.
 *
 * A model that cannot reach the tool it needs does not always say so: a tester's
 * review needed the built-in browser, whose schemas its endpoint never expanded,
 * and it alternated `ToolSearch` and `echo` in a shell, 174 requests at three per
 * second, until a human stopped it by hand, four times. Neither the hung reap
 * (the turn was talking) nor the turn budget (hours) catches a loop that fast.
 *
 * Rule: an exchange is a tool call and the result it got. Among the mission's
 * last `WINDOW` exchanges, the same call answered the same way `WARN_AT` times
 * gets the agent a warning in its running turn; `STOP_AT` times after that
 * warning stops the mission (cause `tool_loop`, not replayed: the replay would
 * loop again). The result is part of the key on purpose: running the same test
 * between two edits is work as long as its output changes. Tools made to wait
 * (a job's output, a mission's status, a `sleep`) are left out: polling repeats
 * itself by design.
 *
 * A dialect whose `tool_use` input does not tell what the call did (a patch
 * reported as paths, without its diff) marks the block `input_partial`: its
 * successes cannot be told from progress, so they never match one another. Its
 * failures count like any other call.
 *
 * State is in memory, per mission: a daemon restart starts every count at zero.
 */
import { createHash } from 'node:crypto';

export const TOOL_LOOP_WINDOW = 20;
export const TOOL_LOOP_WARN_AT = 6;
export const TOOL_LOOP_STOP_AT = 12;

/** Tools whose purpose is to wait for something: the same call is how they poll. */
const WAITING_TOOL = /wait|output|status|monitor|sleep|poll/i;
/** A shell command that sleeps is a poll too. */
const SLEEPING_COMMAND = /\bsleep\b|Start-Sleep|\btimeout\s+\/t\b/i;
/** Enough of a result to tell two outputs apart without hashing megabytes. */
const RESULT_KEY_CHARS = 4_000;

type LoopState = {
  /** Calls seen, by `tool_use` id, until their result arrives. */
  pending: Map<string, { key: string; tool: string; partial: boolean }>;
  /** Signatures of the last exchanges, oldest first; empty for one that matches no other. */
  recent: string[];
  /** The exchanges the agent was warned about, each until it leaves the window. */
  warned: Set<string>;
};

const states = new Map<string, LoopState>();

export type ToolLoopTrip = {
  verdict: 'warn' | 'stop';
  /** The tool the agent keeps calling. */
  tool: string;
  /** How many of the last exchanges are that same one. */
  count: number;
  window: number;
};

type Block = {
  type?: unknown; id?: unknown; name?: unknown; input?: unknown; input_partial?: unknown;
  tool_use_id?: unknown; content?: unknown; is_error?: unknown;
};

function blocks(payload: unknown): Block[] {
  const content = (payload as { message?: { content?: unknown } } | null)?.message?.content;
  return Array.isArray(content) ? content.filter((b): b is Block => b !== null && typeof b === 'object') : [];
}

function exempt(name: string, input: unknown): boolean {
  if (WAITING_TOOL.test(name)) return true;
  const command = (input as { command?: unknown } | null)?.command;
  return typeof command === 'string' && SLEEPING_COMMAND.test(command);
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
    .join('\n');
}

function digest(...parts: string[]): string {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part).update('\u0000');
  return hash.digest('hex');
}

function stateOf(missionId: string): LoopState {
  let st = states.get(missionId);
  if (!st) {
    st = { pending: new Map(), recent: [], warned: new Set() };
    states.set(missionId, st);
  }
  return st;
}

/**
 * Counts the tool calls of an `assistant` event and the results of a `user`
 * event against the mission's window. Returns the trip a result caused, at most
 * one per event; null otherwise. Every dialect normalizes its tool calls to
 * `tool_use` / `tool_result` blocks, so this holds whatever the backend.
 */
export function noteToolLoop(missionId: string, type: string, payload: unknown): ToolLoopTrip | null {
  if (type === 'assistant') {
    for (const block of blocks(payload)) {
      if (block.type !== 'tool_use' || typeof block.id !== 'string' || typeof block.name !== 'string') continue;
      if (exempt(block.name, block.input)) continue;
      const st = stateOf(missionId);
      const key = digest(block.name, JSON.stringify(block.input ?? null));
      st.pending.set(block.id, { key, tool: block.name, partial: block.input_partial === true });
      // A call whose result never came (an interrupted turn) must not pile up.
      if (st.pending.size > TOOL_LOOP_WINDOW * 2) st.pending.delete(st.pending.keys().next().value as string);
    }
    return null;
  }
  if (type !== 'user') return null;
  const st = states.get(missionId);
  if (!st) return null;
  let trip: ToolLoopTrip | null = null;
  for (const block of blocks(payload)) {
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
    const call = st.pending.get(block.tool_use_id);
    if (!call) continue;
    st.pending.delete(block.tool_use_id);
    // Still a slot of the window, as a different edit would be with any other tool.
    const exchange = call.partial && block.is_error !== true ? '' : digest(call.key, resultText(block.content).slice(0, RESULT_KEY_CHARS));
    st.recent.push(exchange);
    if (st.recent.length > TOOL_LOOP_WINDOW) st.recent.shift();
    // The agent moved on from what it was warned about: the same loop later is warned again.
    for (const warned of st.warned) if (!st.recent.includes(warned)) st.warned.delete(warned);
    if (!exchange) continue;
    const count = st.recent.filter((e) => e === exchange).length;
    if (st.warned.has(exchange) && count >= TOOL_LOOP_STOP_AT) {
      trip = { verdict: 'stop', tool: call.tool, count, window: TOOL_LOOP_WINDOW };
    } else if (!st.warned.has(exchange) && count >= TOOL_LOOP_WARN_AT) {
      st.warned.add(exchange);
      if (trip?.verdict !== 'stop') trip = { verdict: 'warn', tool: call.tool, count, window: TOOL_LOOP_WINDOW };
    }
  }
  return trip;
}

/** What the agent reads in its running turn when it trips the warning. */
export function toolLoopWarning(trip: ToolLoopTrip): string {
  return [
    `Timon: you called \`${trip.tool}\` with the same input and got the same result ${trip.count} times`,
    `in your last ${trip.window} tool calls. Repeating it will not change the outcome.`,
    `If a tool you need is unavailable or its schema never loaded, do not search for it again and do not`,
    `simulate the step: say so in your answer, or close your task as blocked with that reason, and stop.`,
    `If the same call goes on, Timon stops this mission.`,
  ].join(' ');
}

/** The mission is over: its counts go with it. */
export function clearToolLoop(missionId: string): void {
  states.delete(missionId);
}
