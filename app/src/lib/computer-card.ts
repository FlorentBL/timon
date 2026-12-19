/**
 * The computer-use card of the thread: the consecutive `timon-computer` calls of a conversation drawn as ONE
 * card (a plain title, the application, a thumbnail of what the agent sees, the list of its actions) instead
 * of one line per call. Pure functions only; the card itself is `components/chat/computer-card.tsx`.
 *
 * Nothing the agent typed ever reaches a title or a line: a typed text and a written value are reduced to
 * their length, exactly as the daemon's journal does.
 */

import { t } from '@/lib/i18n';
import { sharedGet } from '@/lib/shared-read';

/** What the grouping needs of a tool call (a structural subset of the thread's own type). */
export interface ComputerCallLike {
  id: string;
  name?: string;
  input?: Record<string, unknown>;
  startedAt?: number;
  result?: { text: string; isError: boolean };
  interrupted?: boolean;
}

/** One line of the conversation's journal, as the daemon serves it. */
export interface ComputerCardEntry {
  id: number;
  at: number;
  command: string;
  args: Record<string, unknown>;
  result: string;
  duration_ms: number;
  thumb: string | null;
  /** The tool call the line belongs to (`<mcp instance>.<sequence>`); null for a line written before calls were numbered. */
  call_key?: string | null;
}

const TOOL_NAME = /^(?:mcp__[A-Za-z0-9_-]*computer[A-Za-z0-9_-]*__)?computer_([a-z0-9_]+)$/;
const THUMB_NAME = /^[0-9a-f-]{36}\.(?:jpg|png)$/;
const MARK_THUMB = /"thumb"\s*:\s*"([0-9a-f-]{36}\.(?:jpg|png))"/;
const CALL_KEY = /^([a-z0-9]{4,16})\.(\d{1,9})$/;
const MARK_CALL = /"call"\s*:\s*"([a-z0-9]{4,16}\.\d{1,9})"/;
/** The readable name an `open_app` answer reports (`"name":"Calculator"`). */
const MARK_NAME = /"name"\s*:\s*"((?:[^"\\]|\\.){1,100})"/;
const MARK_APP = /"app"\s*:\s*"((?:[^"\\]|\\.){1,100})"/;

/** The daemon command behind a tool name (`click` for `mcp__timon-computer__computer_click`, Claude, or `mcp__timon_computer__computer_click`, Codex, which turns the dash into an underscore); null for any other tool. */
export function computerCommandOf(name: string | undefined): string | null {
  return name ? TOOL_NAME.exec(name)?.[1] ?? null : null;
}

export type ComputerBlock<T> = { kind: 'tool'; tool: T } | { kind: 'computer'; tools: T[] };

/** The calls of a bubble in order, the consecutive computer ones folded into one block. */
export function groupComputerCalls<T extends ComputerCallLike>(tools: readonly T[]): ComputerBlock<T>[] {
  const out: ComputerBlock<T>[] = [];
  for (const tool of tools) {
    if (computerCommandOf(tool.name) === null) { out.push({ kind: 'tool', tool }); continue; }
    const last = out[out.length - 1];
    if (last?.kind === 'computer') last.tools.push(tool);
    else out.push({ kind: 'computer', tools: [tool] });
  }
  return out;
}

export type StackedSegment<T> = { kind: 'stack'; tools: T[] } | { kind: 'computer'; tools: T[] };

/** The stacked mode's layout: each contiguous block of computer calls is a card, the other calls
 *  between them stay in a stack of chips each, in message order. No empty stack is produced. */
export function splitStackedCalls<T extends ComputerCallLike>(tools: readonly T[]): StackedSegment<T>[] {
  const out: StackedSegment<T>[] = [];
  for (const block of groupComputerCalls(tools)) {
    if (block.kind === 'computer') { out.push({ kind: 'computer', tools: block.tools }); continue; }
    const last = out[out.length - 1];
    if (last?.kind === 'stack') last.tools.push(block.tool);
    else out.push({ kind: 'stack', tools: [block.tool] });
  }
  return out;
}

/** One action as the card counts and lists it. `detail` never holds typed text. */
export interface ComputerAction { command: string; detail: string }

const CLICKS = new Set(['click', 'double_click']);
const A11Y_PRESSES = new Set(['press', 'select', 'show_menu', 'expand', 'collapse']);

/** What an action says of its arguments: where, which key, how many characters: never the characters. */
export function actionDetail(command: string, args: Record<string, unknown>): string {
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  switch (command) {
    case 'type':
      return num(args.length) ? t('computerCard.characters', { count: args.length }) : typeof args.text === 'string' ? t('computerCard.characters', { count: args.text.length }) : '';
    case 'key': return typeof args.keys === 'string' ? args.keys.slice(0, 100) : '';
    case 'open_app': return typeof args.app === 'string' ? args.app.slice(0, 100) : '';
    case 'a11y_action': {
      const written = num(args.valueLength) ? args.valueLength : typeof args.value === 'string' ? args.value.length : null;
      const what = typeof args.action === 'string' ? args.action : (typeof args.do === 'string' ? args.do : '');
      return written === null ? what : `${what} · ${t('computerCard.characters', { count: written })}`;
    }
    case 'wait_for': return typeof args.condition === 'string' ? args.condition : '';
    case 'wait': return num(args.ms) ? `${args.ms} ms` : '';
    default:
      if (num(args.mark)) return t('computerCard.mark', { n: args.mark });
      if (num(args.x) && num(args.y)) return `${Math.round(args.x)}, ${Math.round(args.y)}`;
      return '';
  }
}

/** The actions a tool call stands for: one, or the steps of a `computer_actions` batch. */
function actionsOf(tool: ComputerCallLike): ComputerAction[] {
  const command = computerCommandOf(tool.name);
  if (!command) return [];
  const input = tool.input ?? {};
  if (command === 'actions') {
    const steps = Array.isArray(input.steps) ? input.steps : [];
    const out: ComputerAction[] = [];
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const { action, do: what, ...rest } = step as Record<string, unknown>;
      if (typeof action !== 'string') continue;
      out.push({ command: action, detail: actionDetail(action, action === 'a11y_action' ? { ...rest, action: what } : rest) });
    }
    if (input.screenshot !== false) out.push({ command: 'screenshot', detail: '' });
    return out;
  }
  return [{ command, detail: actionDetail(command, input) }];
}

/** The application's name from a result's text (the daemon's facts), a launch, or null. */
function appFromText(text: string, key: RegExp = MARK_APP): string | null {
  const m = key.exec(text);
  if (!m?.[1]) return null;
  try { return JSON.parse(`"${m[1]}"`) as string; } catch { return null; }
}

function baseName(app: string): string {
  const name = app.split(/[\\/]/).pop() ?? app;
  return name.replace(/\.(?:app|exe)$/i, '');
}

/** `com.apple.calculator`: a reverse-DNS identifier, not a name a person reads. */
function looksLikeBundleId(name: string): boolean {
  return /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9_-]+){2,}$/.test(name);
}

/** The name of the stored capture a result mentions, or null. */
export function thumbOfResult(text: string | undefined): string | null {
  const name = text ? MARK_THUMB.exec(text)?.[1] : undefined;
  return name && THUMB_NAME.test(name) ? name : null;
}

export type ComputerCardState = 'running' | 'done' | 'refused';

export interface ComputerCardView {
  title: string;
  app: string | null;
  state: ComputerCardState;
  /** The error code of the last refused action; null when the journal is not there to say. */
  code: string | null;
  /** The name of the latest capture of the window, or null. */
  thumb: string | null;
  actions: ComputerAction[];
}

function counted(actions: readonly ComputerAction[]): { clicks: number; typings: number; keys: number } {
  let clicks = 0; let typings = 0; let keys = 0;
  for (const a of actions) {
    if (CLICKS.has(a.command) || (a.command === 'a11y_action' && A11Y_PRESSES.has(a.detail.split(' · ')[0] ?? ''))) clicks += 1;
    else if (a.command === 'type' || (a.command === 'a11y_action' && a.detail.startsWith('set_value'))) typings += 1;
    else if (a.command === 'key') keys += 1;
  }
  return { clicks, typings, keys };
}

/** "Calculator — 4 clicks, 1 entry", or what is known of it. Never includes anything typed. */
export function computerCardTitle(app: string | null, actions: readonly ComputerAction[]): string {
  const { clicks, typings, keys } = counted(actions);
  const parts: string[] = [];
  if (clicks) parts.push(t('computerCard.clicks', { count: clicks }));
  if (typings) parts.push(t('computerCard.typings', { count: typings }));
  if (keys) parts.push(t('computerCard.keys', { count: keys }));
  if (parts.length === 0) parts.push(t('computerCard.looking'));
  return `${app ?? t('computerCard.computer')} — ${parts.join(', ')}`;
}

/**
 * Builds the card of one group of consecutive calls. `entries` is the conversation's journal: when it holds
 * lines for the group (same time span) they give the application, the real result and the durations;
 * without it the card still works from the calls alone.
 */
export function summarizeComputerCalls(tools: readonly ComputerCallLike[], entries: readonly ComputerCardEntry[] = []): ComputerCardView {
  const mine = entriesOfGroup(tools, entries);
  const actions = mine.length > 0 ? mine.map((e) => ({ command: e.command, detail: actionDetail(e.command, e.args) })) : tools.flatMap(actionsOf);
  let app: string | null = null;
  // A bundle identifier is what the agent typed to open the app: any readable name the desktop reported wins.
  let bundleApp: string | null = null;
  for (const e of mine) {
    if (typeof e.args.app !== 'string') continue;
    const name = baseName(e.args.app);
    if (looksLikeBundleId(name)) bundleApp = name; else app = name;
  }
  if (!app) {
    for (const tool of tools) {
      const fromInput = computerCommandOf(tool.name) === 'open_app' && typeof tool.input?.app === 'string' ? baseName(tool.input.app) : null;
      const isOpen = computerCommandOf(tool.name) === 'open_app';
      const fromResult = tool.result ? (isOpen ? appFromText(tool.result.text, MARK_NAME) : appFromText(tool.result.text)) : null;
      const found = [fromResult, fromInput].find((n) => n && !looksLikeBundleId(n)) ?? null;
      app = found ?? app;
      bundleApp ??= fromResult ?? fromInput;
    }
  }
  app ??= bundleApp;
  // The latest picture wins: the journal also holds the live thumbnail of each action, which no call's text
  // names. A capture a call returned that the journal has not listed yet is newer than any journal line.
  let toolThumb: string | null = null;
  for (const tool of tools) toolThumb = thumbOfResult(tool.result?.text) ?? toolThumb;
  let journalThumb: string | null = null;
  for (const e of mine) journalThumb = e.thumb ?? journalThumb;
  const thumb = toolThumb && (!journalThumb || !mine.some((e) => e.thumb === toolThumb)) ? toolThumb : journalThumb;
  const running = tools.some((tool) => !tool.result && !tool.interrupted);
  const lastEntry = mine[mine.length - 1];
  const refusedByJournal = lastEntry !== undefined && lastEntry.result !== 'ok';
  const refused = mine.length > 0 ? refusedByJournal : tools[tools.length - 1]?.result?.isError === true;
  return {
    title: computerCardTitle(app, actions),
    app,
    state: running ? 'running' : refused ? 'refused' : 'done',
    code: refusedByJournal ? lastEntry.result : null,
    thumb,
    actions,
  };
}

/** Slack around a group's calls, used only for the lines that carry no call number (older ones). */
const BEFORE_MS = 3_000;
const AFTER_MS = 45_000;

/** The number the computer MCP gave a call, read from the text of its answer; null when the answer has none. */
export function callOfResult(text: string | undefined): string | null {
  return text ? MARK_CALL.exec(text)?.[1] ?? null : null;
}

function parsedCall(key: string | null | undefined): { instance: string; seq: number } | null {
  const m = key ? CALL_KEY.exec(key) : null;
  return m ? { instance: m[1]!, seq: Number(m[2]) } : null;
}

/**
 * The journal lines that belong to a group. A line carries the number of the call that ran it and the
 * call's answer names the same number, so the match is exact: two groups never list the same line, however
 * close in time. A call whose answer has no number (an error, a tree, one still running) sits between
 * numbered ones: the lines numbered in between are its own; while the group is still open, those after its
 * last number too. Only lines written before calls were numbered are matched by the time of the calls.
 */
export function entriesOfGroup(tools: readonly ComputerCallLike[], entries: readonly ComputerCardEntry[]): ComputerCardEntry[] {
  const stamps = tools.map((tool) => tool.startedAt).filter((v): v is number => typeof v === 'number');
  const open = tools.some((tool) => !tool.result && !tool.interrupted);
  const ranges = new Map<string, { min: number; max: number }>();
  // The calls before the first and after the last numbered one: an image answer (Codex's screenshot) or a
  // tree carries no number, yet its journal line is numbered. Such a line is claimed only when its number
  // is within reach of the range AND its command is one of those calls' own. Kept on purpose after the
  // multi-block fix: results stored before it, or a failed/interrupted call, still lack their number.
  const numbered = tools.map((tool) => parsedCall(callOfResult(tool.result?.text)));
  const first = numbered.findIndex((c) => c !== null);
  const last = numbered.length - 1 - [...numbered].reverse().findIndex((c) => c !== null);
  const edge = (list: readonly ComputerCallLike[]): { n: number; commands: Set<string>; any: boolean } => {
    const commands = new Set(list.map((tool) => computerCommandOf(tool.name)).filter((c): c is string => c !== null));
    return { n: list.length, commands, any: commands.has('actions') };
  };
  const lead = first > 0 ? edge(tools.slice(0, first)) : null;
  const trail = first >= 0 && last < tools.length - 1 ? edge(tools.slice(last + 1)) : null;
  for (const tool of tools) {
    const call = parsedCall(callOfResult(tool.result?.text));
    if (!call) continue;
    const range = ranges.get(call.instance);
    ranges.set(call.instance, range ? { min: Math.min(range.min, call.seq), max: Math.max(range.max, call.seq) } : { min: call.seq, max: call.seq });
  }
  if (stamps.length === 0 && ranges.size === 0) return [];
  const from = stamps.length > 0 ? Math.min(...stamps) - BEFORE_MS : Number.NEGATIVE_INFINITY;
  const to = open ? Number.POSITIVE_INFINITY : stamps.length > 0 ? Math.max(...stamps) + AFTER_MS : Number.NEGATIVE_INFINITY;
  return entries.filter((e) => {
    const call = parsedCall(e.call_key);
    if (!call) return e.at >= from && e.at <= to;
    const range = ranges.get(call.instance);
    if (range) {
      if (call.seq >= range.min && (call.seq <= range.max || (open && e.at >= from))) return true;
      if (e.at < from || e.at > to) return false;
      const ok = (edgeOf: { n: number; commands: Set<string>; any: boolean } | null): boolean => edgeOf !== null && (edgeOf.any || edgeOf.commands.has(e.command));
      if (call.seq > range.max) return call.seq <= range.max + (trail?.n ?? 0) && ok(trail);
      return call.seq >= range.min - (lead?.n ?? 0) && ok(lead);
    }
    // A numbered line nobody's answer names: only a group still running with no number yet can own it.
    return ranges.size === 0 && open && e.at >= from;
  });
}

/** The daemon path of a conversation's journal; null for an id that is not one. */
export function uiComputerMissionJournalPath(missionId: string): string | null {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(missionId) ? `/api/computer/journal?mission=${encodeURIComponent(missionId)}` : null;
}

/** The daemon path of a thumbnail; null unless both parts are what the daemon wrote. */
export function uiComputerThumbPath(missionId: string, name: string): string | null {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(missionId) && THUMB_NAME.test(name)
    ? `/api/computer/thumb/${encodeURIComponent(missionId)}/${name}` : null;
}

/** Same-origin address of a thumbnail, for an `<img>`; null for an unusable name. */
export function computerThumbUrl(missionId: string, name: string): string | null {
  return uiComputerThumbPath(missionId, name) ? `/api/ui/computer/thumb/${encodeURIComponent(missionId)}/${name}` : null;
}

/**
 * The conversation's journal; null when it cannot be read (the card then works from the calls alone).
 * Every bubble with computer calls reads it: overlapping reads of one conversation leave as one request,
 * and a settled answer is never replayed, so a later read still sees the new lines.
 */
export async function fetchMissionComputerJournal(missionId: string): Promise<ComputerCardEntry[] | null> {
  if (!uiComputerMissionJournalPath(missionId)) return null;
  try {
    const r = await sharedGet(`/api/ui/computer/journal?mission=${encodeURIComponent(missionId)}`);
    if (!r.ok) return null;
    const body = await r.json() as { entries?: unknown };
    return Array.isArray(body.entries) ? (body.entries as ComputerCardEntry[]) : null;
  } catch {
    return null;
  }
}
