'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react';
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
 * The draft typed while a chat was still opening, moved to the conversation
 * it was opened for once that one is known. Before the bind, the composer
 * writes under the key it can name: the requested mission under the host
 * agent, or the agent alone when the URL names no mission (its latest is
 * looked up). The bound conversation may then have another key (the mission
 * belongs to another agent, or the latest mission was found): the words
 * follow it. A draft already waiting there is never overwritten, and the
 * early key keeps the text in that case. Returns the moved text, or `null`.
 */
export function carryEarlyDraft(from: string, to: string): string | null {
  if (from === to) return null;
  const text = loadDraft(from);
  if (text === '' || loadDraft(to) !== '') return null;
  saveDraft(to, text);
  saveDraft(from, '');
  return text;
}

/**
 * Sets the composer's text. `store: false` shows a text without making it the
 * stored draft: a prompt recalled from the history is not what the person was
 * writing, and leaving the page on it used to replace their draft for good.
 */
export type ComposerDraftSetter = (value: SetStateAction<string>, opts?: { store?: boolean }) => void;

/**
 * The composer's text outside React state: whoever holds it reads it with
 * `get()` when it acts (send, dictation) and only the component that paints
 * it subscribes. The chat page holds it, so a keystroke no longer re-renders
 * the whole conversation.
 */
export type ComposerDraftStore = {
  get: () => string;
  set: ComposerDraftSetter;
  subscribe: (listener: () => void) => () => void;
};

/**
 * The composer's text, kept across unmounts (page or window switch, reload).
 * Starts empty and hydrates in an effect so the server render and the first
 * client render agree; the write is synchronous so a draft typed right before
 * the page goes away is already stored.
 */
export function useComposerDraftStore(key: string): ComposerDraftStore {
  const [store] = useState(() => {
    let text = '';
    let owner = key;
    const listeners = new Set<() => void>();
    const emit = () => { for (const listener of listeners) listener(); };
    return {
      get: () => text,
      set: ((value, opts) => {
        const next = typeof value === 'function' ? value(text) : value;
        text = next;
        emit();
        if (opts?.store !== false) saveDraft(owner, next);
      }) as ComposerDraftSetter,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      load: (next: string) => {
        owner = next;
        text = loadDraft(next);
        emit();
      },
    };
  });

  useEffect(() => store.load(key), [store, key]);

  return store;
}

/** The draft's text as React state, for the component that paints it. */
export function useDraftText(store: ComposerDraftStore): string {
  return useSyncExternalStore(store.subscribe, store.get, () => '');
}

export function useComposerDraft(key: string): [string, ComposerDraftSetter] {
  const store = useComposerDraftStore(key);
  return [useDraftText(store), store.set];
}

/**
 * The chat's draft, with its early part: before the chat is `ready`, the
 * text goes under the mission the chat asked for (`requestedMission`), else
 * under the agent; once ready, under the conversation bound (`missionId`),
 * where the early words are carried (`carryEarlyDraft`). The agent's own key
 * is also its new conversation's draft: it is carried only if the person
 * typed meanwhile, never an older draft that was just sitting there.
 * Returns the draft's store (the page reads it, only the composer subscribes)
 * and the key it is stored under.
 */
export function useChatDraft(opts: {
  agentId: string;
  /** The agent the chat was opened on, whose key holds the early words when no mission is named. */
  hostAgentId: string;
  missionId: string | null;
  requestedMission: string | null;
  ready: boolean;
}): [ComposerDraftStore, string] {
  const { agentId, hostAgentId, missionId, requestedMission, ready } = opts;
  const owner = draftKey(agentId, missionId ?? (ready ? null : requestedMission));
  const base = useComposerDraftStore(owner);
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const typedEarly = useRef(false);
  const store = useMemo<ComposerDraftStore>(() => ({
    ...base,
    set: (value, setOpts) => {
      if (!readyRef.current) typedEarly.current = true;
      base.set(value, setOpts);
    },
  }), [base]);
  const earlyOwner = useRef<string | null>(null);
  // Declared after `useComposerDraftStore`: its load of the new key runs first, the carry then fills it.
  useEffect(() => {
    if (!ready) { earlyOwner.current = owner; return; }
    const from = earlyOwner.current;
    earlyOwner.current = null;
    if (from === null || (from === draftKey(hostAgentId) && !typedEarly.current)) return;
    const moved = carryEarlyDraft(from, owner);
    if (moved !== null) base.set(moved);
  }, [ready, owner, hostAgentId, base]);
  return [store, owner];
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
