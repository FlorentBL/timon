/**
 * Whether the conversation's current turn was typed in the Chrome side panel.
 *
 * A lent tab is reachable only from such a turn: a routine, the app or another
 * agent that writes into the same conversation must not drive the person's tab.
 */
import { isChromeOrigin } from './origin.js';

type Row = { type: string; payload: string };
type Payload = { message?: { content?: unknown }; origin?: { kind?: unknown; from?: unknown; window_id?: unknown } };

/** Rows oldest first, as `listChatEvents` returns them. Tool results are `user` rows too: they carry no text and no origin, so they are skipped. */
export function latestTurnIsChrome(rows: readonly Row[]): boolean {
  return latestChromeTurn(rows) !== null;
}

/** The window of the panel the current turn was typed in, when it is a Chrome turn that said which one. */
export function latestTurnWindow(rows: readonly Row[]): number | null {
  const turn = latestChromeTurn(rows);
  const id = turn?.window_id;
  return Number.isInteger(id) && (id as number) >= 0 ? (id as number) : null;
}

/** The origin of the current turn when it is the Chrome panel's, else null. */
function latestChromeTurn(rows: readonly Row[]): { window_id?: unknown } | null {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.type !== 'user') continue;
    let payload: Payload | null;
    try {
      payload = JSON.parse(row.payload) as typeof payload;
    } catch {
      continue;
    }
    if (!payload || typeof payload !== 'object') continue;
    const content = payload.message?.content;
    const hasText = typeof content === 'string' || (Array.isArray(content) && content.some((b) => b?.type === 'text'));
    if (!payload.origin && !hasText) continue;
    return isChromeOrigin(payload.origin) ? payload.origin! : null;
  }
  return null;
}
