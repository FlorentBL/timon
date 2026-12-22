import { useEffect, useRef, useState, type RefObject } from 'react';

import { FindBar } from '@/components/chat/find-bar';
import { t as i18n } from '@/lib/i18n';
import { clearMatches, findInElement, paintMatches, revealMatch, stepMatch } from '@/lib/file-preview/find';

/* ─────────────────────────────────────────────────────────────────
   Find in the file preview: a field over the document, the number of
   matches, the current one painted apart. Enter / Shift+Enter go to the
   next / previous match, Escape closes the bar (not the preview).
   ──────────────────────────────────────────────────────────────────── */

/** Time for a sheet switched or a document loaded to settle before it is searched again. */
const RESEARCH_DELAY_MS = 60;

export function PreviewFindBar({ target, onClose }: {
  /** The element whose text is searched. */
  target: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Range[]>([]);
  const [current, setCurrent] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  // Searched again when the document under it changes (another sheet, the
  // document finishing to load), not only when the query does.
  useEffect(() => {
    const root = target.current;
    if (!root) return;
    const run = () => {
      const found = findInElement(root, query);
      setMatches(found);
      setCurrent((index) => (found.length === 0 ? -1 : Math.min(Math.max(index, 0), found.length - 1)));
    };
    run();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, RESEARCH_DELAY_MS);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); if (timer) clearTimeout(timer); };
  }, [target, query]);

  useEffect(() => {
    paintMatches(matches, current);
    const active = matches[current];
    if (active) revealMatch(active);
  }, [matches, current]);

  useEffect(() => clearMatches, []);

  const step = (direction: 1 | -1) => setCurrent((index) => stepMatch(index, matches.length, direction));
  const total = matches.length;
  const count = !query.trim() ? '' : total === 0 ? i18n('filePreview.findNone') : i18n('filePreview.findCount', { index: current + 1, total });

  return (
    <FindBar
      inputRef={input}
      query={query}
      onQueryChange={setQuery}
      label={i18n('filePreview.find')}
      count={count}
      hasMatches={total > 0}
      onStep={step}
      onClose={onClose}
    />
  );
}
