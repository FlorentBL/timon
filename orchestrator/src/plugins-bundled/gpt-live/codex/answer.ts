/**
 * The written answer of a delegated turn, as the voice is to say it. A page
 * frozen by its phone cannot hand it over, so the daemon reads it from the
 * mission itself, the same words the page would have sent.
 */
import { bus, type BusEvent } from '../../../bus.js';
import type { EventRow } from '../../../db.js';

/** Tells the voice calls a turn ended, so one waiting for its answer gets it. Returns the undo. */
export function followTurnEnds(voice: { turnEnded: (missionId: string) => void }): () => void {
  const onEvent = (event: BusEvent): void => {
    // A cancelled turn was steered or stopped: it is not the answer.
    if (event.kind !== 'turn_complete' || event.outcome === 'cancelled') return;
    try {
      voice.turnEnded(event.missionId);
    } catch {
      // Never the publisher's problem.
      console.warn('[gpt-live] an answer could not be read for the voice');
    }
  };
  bus.on('event', onEvent);
  return () => { bus.off('event', onEvent); };
}

/** Both as the page has them (`app/src/lib/gpt-live/bridge.ts`, `spokenAnswer`). */
const MAX_SPOKEN_CHARS = 1400;
const CODE = ' (code shown in the chat) ';

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };

/** The text a reader would see once the markdown is rendered. */
function plain(markdown: string): string {
  // Code is set aside first: what it holds is not markup.
  const spans: string[] = [];
  const text = markdown
    .replace(/^ {0,3}(```|~~~)[^\n]*(?:\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S])))/gm, CODE)
    .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, code: string) => `\u0000${spans.push(code) - 1}\u0000`)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^ {0,3}\[[^\]]+\]:\s+\S.*$/gm, '')
    .replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, '')
    .replace(/\[([^\]]*)\](?:\((?:[^()]|\([^)]*\))*\)|\[[^\]]*\])/g, '$1')
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, '')
    // A table's ruler and a rule under or between paragraphs say nothing.
    .replace(/^[ \t]*\|?[ \t:]*-{3,}[-| \t:]*$/gm, '')
    .replace(/^[ \t]*(?:=+|([-*_])(?:[ \t]*\1){2,})[ \t]*$/gm, '')
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, '')
    .replace(/^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm, '$1')
    .replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '')
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, row: string) => row.replace(/\|/g, ' '))
    .replace(/(\*\*|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}])/gu, '$1')
    .replace(/(?<![\\*])\*(?=[^\s*])([^*\n]*?[^\s*\\])\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}\\])_(?=\S)([^\n]*?\S)_(?![\p{L}\p{N}])/gu, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1')
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name: string) => ENTITIES[name]!);
  return text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => spans[Number(index)] ?? '');
}

export function spokenMarkdown(markdown: string): string {
  const text = plain(markdown).replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_SPOKEN_CHARS) return text;
  const cut = text.slice(0, MAX_SPOKEN_CHARS);
  const sentence = cut.lastIndexOf('. ');
  return `${sentence > MAX_SPOKEN_CHARS / 2 ? cut.slice(0, sentence + 1) : cut}… (the rest is in the chat)`;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function payload(row: EventRow): Record<string, unknown> {
  try { return object(JSON.parse(row.payload)); } catch { return {}; }
}

function textBlocks(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.map(object).filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string);
}

export type TurnAnswer = {
  /** Spoken-ready; empty when the agent wrote nothing. */
  text: string;
  /** The turn that answers has its result. */
  over: boolean;
};

/**
 * What the agent wrote after the message carrying `request`, up to the end of
 * that turn. `null` when the mission does not hold the message yet (still
 * queued by the page). `since` keeps an identical earlier request out.
 * Sub-agents' words stay theirs, as in the chat.
 */
export function turnAnswer(events: readonly EventRow[], request: string, since: number): TurnAnswer | null {
  const wanted = request.trim();
  let anchor = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const row = events[i]!;
    if (row.timestamp < since) break;
    if (row.type !== 'user') continue;
    const p = payload(row);
    if (p.parent_tool_use_id) continue;
    if (textBlocks(object(p.message).content).join('\n').includes(wanted)) { anchor = i; break; }
  }
  if (anchor < 0) return null;
  const written: string[] = [];
  for (const row of events.slice(anchor + 1)) {
    if (row.type !== 'assistant' && row.type !== 'result') continue;
    const p = payload(row);
    if (p.parent_tool_use_id) continue;
    if (row.type === 'result') {
      // A turn Timon replays or a steer cut goes on.
      if ((p.timon_retry !== undefined && p.timon_retry !== null) || p.timon_steered === true) continue;
      return { text: spokenMarkdown(written.join('\n')), over: true };
    }
    written.push(...textBlocks(object(p.message).content).filter((text) => text.trim() !== ''));
  }
  return { text: spokenMarkdown(written.join('\n')), over: false };
}
