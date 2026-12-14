'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { machineLocalStorage } from '@/lib/machines/machine-storage';

const PREFIX = 'timon.composer-draft.v1:';

/** One draft per conversation: the agent, plus the pinned mission when the
 *  host embeds the chat on a specific thread. */
export function draftKey(agentId: string, missionId?: string | null): string {
  return `${PREFIX}${agentId}${missionId ? `#${missionId}` : ''}`;
}

function storage(): Storage | null {
  try {
    return machineLocalStorage();
  } catch {
    return null;
  }
}

export function loadDraft(key: string): string {
  try {
    return storage()?.getItem(key) ?? '';
  } catch {
    return '';
  }
}

/** An empty draft removes its entry: sending must leave nothing behind. */
export function saveDraft(key: string, text: string): void {
  const store = storage();
  if (!store) return;
  try {
    if (text === '') store.removeItem(key);
    else store.setItem(key, text);
  } catch {
    /* quota or disabled storage: the draft simply stays in memory */
  }
}

/**
 * Sets the composer's text. `store: false` shows a text without making it the
 * stored draft: a prompt recalled from the history is not what the person was
 * writing, and leaving the page on it used to replace their draft for good.
 */
export type ComposerDraftSetter = (value: SetStateAction<string>, opts?: { store?: boolean }) => void;

/**
 * The composer's text, kept across unmounts (page or window switch, reload).
 * Starts empty and hydrates in an effect so the server render and the first
 * client render agree; the write is synchronous so a draft typed right before
 * the page goes away is already stored.
 */
export function useComposerDraft(key: string): [string, ComposerDraftSetter] {
  const [text, setText] = useState('');
  const textRef = useRef('');
  const keyRef = useRef(key);

  useEffect(() => {
    keyRef.current = key;
    textRef.current = loadDraft(key);
    setText(textRef.current);
  }, [key]);

  const setDraft = useCallback<ComposerDraftSetter>((value, opts) => {
    const next = typeof value === 'function' ? value(textRef.current) : value;
    textRef.current = next;
    setText(next);
    if (opts?.store !== false) saveDraft(keyRef.current, next);
  }, []);

  return [text, setDraft];
}

export type ComposerQuote = {
  id: string;
  eventId: number | null;
  author: string;
  excerpt: string;
  markdown: string;
};

function readQuotes(stored: string): ComposerQuote[] {
  if (!stored) return [];
  try {
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is ComposerQuote =>
      item !== null && typeof item === 'object' &&
      typeof item.id === 'string' && (item.eventId === null || Number.isSafeInteger(item.eventId)) &&
      typeof item.author === 'string' && typeof item.excerpt === 'string' &&
      typeof item.markdown === 'string' && item.markdown.trim().length > 0);
  } catch {
    return [];
  }
}

/** Use the same conversation and machine scope as the text draft. */
export function useComposerQuotes(key: string) {
  const [stored, setStored] = useComposerDraft('timon.composer-quotes.v1:' + key);
  const quotes = useMemo(() => readQuotes(stored), [stored]);
  const setQuotes = useCallback((update: SetStateAction<ComposerQuote[]>) => {
    setStored((previous) => {
      const next = typeof update === 'function' ? update(readQuotes(previous)) : update;
      return next.length ? JSON.stringify(next) : '';
    });
  }, [setStored]);

  return [quotes, setQuotes] as const;
}

/** Assemble the user turn at dispatch so the same text goes out via send, steer or queue. */
export function textWithQuotes(text: string, quotes: readonly ComposerQuote[]): string {
  if (quotes.length === 0) return text;
  const blocks = quotes.map(({ markdown }) =>
    markdown.split(/\r?\n/).map((line) => line ? '> ' + line : '>').join('\n'));
  return [...blocks, text].filter(Boolean).join('\n\n');
}
