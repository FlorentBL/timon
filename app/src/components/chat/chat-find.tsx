/**
 * Find in the open conversation (Ctrl/Cmd+F, F3): the bar above the thread,
 * and what it takes to cover the whole conversation rather than what is on
 * screen. A chat opens on the last page of its journal and mounts the tail of
 * that: the bar reads the older pages (without mounting them), searches the
 * text of every request and reply, and mounts the message of the current match.
 * Until everything is read it says so, and the count is marked partial.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

import { FindBar } from '@/components/chat/find-bar';
import { CHAT_FIND_TEXT, chatFindKey, chatMatches, detachedText, matchIndex, type ChatMatch } from '@/lib/chat-find';
import { createPainter, findInElement, revealMatch, stepMatch } from '@/lib/file-preview/find';
import { t as i18n } from '@/lib/i18n';
import { detectTerminalPlatform } from '@/lib/terminal-keys';

/** A keystroke or a mutation settles before the thread is searched again. */
const SETTLE_MS = 120;

/** How a read of the older history ended. */
export type OlderRead = 'progressed' | 'failed' | 'busy';

/** What the keys asked of the bar: `seq` makes two identical asks two asks. */
export type ChatFindRequest = { seq: number; kind: 'open' | 'next' | 'previous' };

const MODAL = '[role="dialog"][aria-modal="true"], [role="alertdialog"][data-state="open"]';
/** A file preview keeps Ctrl+F while the focus is its own (file-preview-overlay.tsx). */
const PREVIEW = '[data-file-preview]';

function previewHoldsKeys(): boolean {
  const active = document.activeElement;
  return Array.from(document.querySelectorAll(PREVIEW)).some((box) => {
    const frame = box.closest('[role="dialog"]');
    // Docked beside the chat with nothing focused, the preview window is the one on top.
    if (!active || active === document.body) return !!frame;
    return (frame ?? box).contains(active);
  });
}

/**
 * The keys of one chat: taken when the focus is inside it, or nowhere while
 * it is the chat that has the focus of the view (`focused`). Without a
 * conversation to search, the browser keeps them.
 */
export function useChatFindKeys({ root, focused, enabled }: {
  root: RefObject<HTMLElement | null>;
  /** This chat answers keys typed with nothing focused. */
  focused: boolean;
  enabled: boolean;
}): { request: ChatFindRequest | null; close: () => void } {
  const [request, setRequest] = useState<ChatFindRequest | null>(null);
  const close = useCallback(() => setRequest(null), []);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const kind = chatFindKey(event, detectTerminalPlatform());
      const box = root.current;
      if (!kind || !box) return;
      const target = event.target;
      const inside = target instanceof Node && box.contains(target);
      if (!inside && !(focused && target === document.body)) return;
      if (previewHoldsKeys()) return;
      const modal = document.querySelector(MODAL);
      if (modal && !modal.contains(box)) return;
      event.preventDefault();
      setRequest((r) => ({ seq: (r?.seq ?? 0) + 1, kind }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [root, focused, enabled]);
  return { request: enabled ? request : null, close };
}

export function ChatFind<T extends { id: string }>({
  request, messages, htmlOf, scroller, ready, hasOlder, loadOlder, streaming, reveal, onJump, onClose, className,
}: {
  request: ChatFindRequest;
  /** The requests and replies of the loaded history, oldest first. */
  messages: readonly T[];
  /** The HTML a message's bubble draws. */
  htmlOf: (message: T) => string;
  /** The thread's scroll box. */
  scroller: RefObject<HTMLElement | null>;
  /** The conversation is open: its history cursor can be trusted. */
  ready: boolean;
  hasOlder: boolean;
  loadOlder: () => Promise<OlderRead>;
  /** A reply is being written: it is not in `messages` yet. */
  streaming: boolean;
  /** Mounts the thread from this message on, if it is not already. */
  reveal: (id: string) => void;
  /** The view is about to move to a match: stop following the newest message. */
  onJump: () => void;
  onClose: () => void;
  className?: string;
}) {
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [current, setCurrent] = useState<ChatMatch | null>(null);
  const [failed, setFailed] = useState(false);
  /** Bumped after each read, which may add no message at all. */
  const [reads, setReads] = useState(0);
  /** The query has had its one automatic selection, with a match or without. */
  const [picked, setPicked] = useState(false);
  /** One per ask to show a match: asking for the same one again is a new ask. */
  const [asked, setAsked] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  /** The current match still has to be brought into view. */
  const jump = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearched(query), query ? SETTLE_MS : 0);
    return () => clearTimeout(timer);
  }, [query]);

  const wanted = searched.trim() !== '';
  const complete = ready && !hasOlder;

  useEffect(() => {
    if (!wanted || !ready || !hasOlder || failed) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    void loadOlder().then((outcome) => {
      if (!live) return;
      if (outcome === 'failed') setFailed(true);
      // Someone else is reading a page ("show older", a deep link): ask again.
      else if (outcome === 'busy') retry = setTimeout(() => setReads((n) => n + 1), SETTLE_MS);
      else setReads((n) => n + 1);
    });
    return () => { live = false; if (retry) clearTimeout(retry); };
  }, [wanted, ready, hasOlder, failed, reads, loadOlder]);

  // One parsed copy per message object: a message that changes is a new object.
  const parsed = useRef(new WeakMap<T, Element>());
  const matches = useMemo(() => chatMatches(messages, searched, (message) => {
    let root = parsed.current.get(message);
    if (!root) { root = detachedText(htmlOf(message)); parsed.current.set(message, root); }
    return root;
  }), [messages, searched, htmlOf]);

  const index = matchIndex(matches, current);
  const show = useCallback((match: ChatMatch) => {
    setCurrent(match);
    setAsked((n) => n + 1);
  }, []);
  // The first match of the conversation, chosen once all of it has been read
  // (or cannot be): chosen earlier, it would be the first of the last page.
  // Once per query: a match arriving later is only counted, the view stays.
  // While a keystroke settles, `matches` still answers the previous query.
  if (!picked && wanted && searched === query && (complete || failed)) {
    setPicked(true);
    if (current === null && matches.length > 0) show(matches[0]!);
  }

  const changeQuery = (value: string) => { setQuery(value); setCurrent(null); setPicked(false); };
  const step = useCallback((direction: 1 | -1) => {
    if (matches.length === 0) return;
    show(matches[stepMatch(index, matches.length, direction)]!);
  }, [matches, index, show]);

  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (request.kind === 'open') { input.current?.focus(); input.current?.select(); }
    else if (document.activeElement === input.current || query) stepRef.current(request.kind === 'next' ? 1 : -1);
    else input.current?.focus();
    // `query` is read at the key, not a reason to step again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const currentId = current?.id ?? null;
  const currentN = current?.n ?? 0;
  useEffect(() => {
    if (currentId === null) return;
    jump.current = true;
    onJump();
    reveal(currentId);
  }, [currentId, currentN, asked, onJump, reveal]);

  // Escape from the thread or the bar's buttons; the field handles its own.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      const bar = input.current?.closest('[role="search"]');
      if (!scroller.current?.contains(target) && !bar?.contains(target)) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scroller, onClose]);

  const [painter] = useState(() => createPainter('timon-chat-find', 'timon-chat-find-current'));
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const matched = new Set(matches.map((m) => m.id));
    let frame: number | null = null;
    const paint = () => {
      const ranges: Range[] = [];
      let active: Range | null = null;
      for (const bubble of Array.from(box.querySelectorAll('[data-msg-id]'))) {
        const id = bubble.getAttribute('data-msg-id')!;
        const text = matched.has(id) ? bubble.querySelector(`[${CHAT_FIND_TEXT}]`) : null;
        if (!text) continue;
        const found = findInElement(text, searched);
        ranges.push(...found);
        if (id === currentId) active = found[Math.min(currentN, found.length - 1)] ?? null;
      }
      painter.paint(ranges, active);
      if (!active || !jump.current) return;
      jump.current = false;
      const target = active;
      revealMatch(target);
      // Bubbles far off screen have an estimated height until they are drawn.
      frame = requestAnimationFrame(() => revealMatch(target));
    };
    paint();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Paced, not debounced: a reply being written changes the thread more
    // often than SETTLE_MS, and waiting for quiet would never paint.
    const observer = new MutationObserver(() => {
      timer ??= setTimeout(() => { timer = null; paint(); }, SETTLE_MS);
    });
    observer.observe(box, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [scroller, matches, searched, currentId, currentN, asked, painter]);
  useEffect(() => () => painter.clear(), [painter]);

  const total = matches.length;
  const loading = wanted && !complete && !failed;
  const count = !wanted ? ''
    : total === 0 ? (loading ? '…' : i18n('filePreview.findNone'))
      : i18n(complete ? 'filePreview.findCount' : 'chatFind.partialCount', { index: index < 0 ? '–' : index + 1, total });

  return (
    <FindBar
      inputRef={input}
      query={query}
      onQueryChange={changeQuery}
      label={i18n('chatFind.label')}
      count={count}
      hasMatches={total > 0}
      onStep={step}
      onClose={onClose}
      className={className}
    >
      {(loading || (wanted && failed && !complete) || (wanted && streaming)) && (
        <p role="status" className="px-1 pt-1 text-[11.5px] text-muted-foreground">
          {loading && <span className="block">{i18n('chatFind.loading')}</span>}
          {wanted && failed && !complete && (
            <span className="block">
              {i18n('chatFind.incomplete')}{' '}
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => { setFailed(false); setPicked(false); }}>
                {i18n('chatFind.retry')}
              </button>
            </span>
          )}
          {wanted && streaming && <span className="block">{i18n('chatFind.streaming')}</span>}
        </p>
      )}
    </FindBar>
  );
}
