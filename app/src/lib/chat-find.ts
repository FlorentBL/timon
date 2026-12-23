/**
 * Find in a conversation: the matches of a query in the requests and replies
 * of the whole thread, mounted or not. Counted over the same HTML a bubble
 * draws, parsed aside, so the n-th match of a message is the n-th range the
 * page paints in it once it is on screen.
 */

import { findInElement } from '@/lib/file-preview/find';
import type { TerminalPlatform } from '@/lib/terminal-keys';

/** A match, named so that it stays the same while older pages land above it
 *  and new messages below: its message, and its rank inside that message. */
export type ChatMatch = { id: string; n: number };

/** Attribute on the element holding a bubble's text; the page searches it. */
export const CHAT_FIND_TEXT = 'data-chat-find-text';

/** The element a match is looked for in, built from a bubble's HTML without drawing it. */
export function detachedText(html: string): Element {
  return new DOMParser().parseFromString(html, 'text/html').body;
}

export function chatMatches<T extends { id: string }>(
  messages: readonly T[],
  query: string,
  textOf: (message: T) => Element | null,
): ChatMatch[] {
  if (!query.trim()) return [];
  const found: ChatMatch[] = [];
  for (const message of messages) {
    const root = textOf(message);
    if (!root) continue;
    const count = findInElement(root, query).length;
    for (let n = 0; n < count; n++) found.push({ id: message.id, n });
  }
  return found;
}

/** Where `current` sits in the matches, `-1` when it is not one of them. */
export function matchIndex(matches: readonly ChatMatch[], current: ChatMatch | null): number {
  if (!current) return -1;
  return matches.findIndex((m) => m.id === current.id && m.n === current.n);
}

/**
 * What a key asks of the conversation's search, if anything. Opening takes the
 * platform's own modifier only: Ctrl+F on a Mac moves the caret one character
 * forward in a text field, and the composer keeps it.
 */
export function chatFindKey(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  platform: TerminalPlatform,
): 'open' | 'next' | 'previous' | null {
  if (event.altKey) return null;
  if (event.key === 'F3') return event.ctrlKey || event.metaKey ? null : event.shiftKey ? 'previous' : 'next';
  const command = platform === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return command && !event.shiftKey && event.key.toLowerCase() === 'f' ? 'open' : null;
}
