'use client';

import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { applySlash, slashSpanAt } from '@/lib/slash-caret';
import type { ComposerDraftSetter } from '@/lib/composer-draft';
import type { SkillItem, SkillSource } from './chat-types';

/** The composer's slash autocomplete: the caret it follows and the popup it opens. */
export function useSlashMenu(
  input: string,
  setInput: ComposerDraftSetter,
  allSkills: SkillItem[],
  taRef: RefObject<HTMLTextAreaElement | null>,
  onSlashTyped?: () => void,
) {
  // ── Composer slash autocomplete ─────────────────────────────────────
  // Purely visual aid while typing: ZERO execution here. The popup opens
  // as long as the message is a "bare" slash (`/partial`, no space). The
  // actual expansion/execution happens on the orchestrator side ON SEND.
  const [slashSel, setSlashSel] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  /** Caret position, reported by the composer on every input and selection
   *  change. The popup used to key off the whole input matching `^/xxx$`,
   *  which is why it never opened mid-sentence. */
  const [caret, setCaret] = useState(0);
  /** The `/token` the caret sits in, wherever it is in the message: opening
   *  the menu is a typing aid, so it only needs a slash that starts a word.
   *  `start` is that slash's index — `acceptSlash` splices over exactly that
   *  span instead of replacing the whole sentence. */
  const slashHere = useMemo(() => slashSpanAt(input, caret), [input, caret]);
  const slashQuery = slashHere?.query ?? null;
  // The page loads the skills only once a slash is typed; it no longer sees the draft, so it is told here.
  useEffect(() => { if (slashQuery !== null) onSlashTyped?.(); }, [slashQuery, onSlashTyped]);
  const slashSuggestions = useMemo(() => {
    if (slashQuery === null) return [] as SkillItem[];
    // The project's own skills come first: they are what one reaches for
    // inside a project, and the shared ones are the fallback.
    const rank: Record<SkillSource, number> = { project: 0, timon: 1, 'claude-user': 2, plugin: 3 };
    return allSkills
      .filter((s) => !s.shadowed
        && (s.id.toLowerCase().includes(slashQuery)
          || (s.title || '').toLowerCase().includes(slashQuery)))
      .sort((a, b) => (rank[a.source] - rank[b.source]) || a.id.localeCompare(b.id))
      .slice(0, 8);
  }, [slashQuery, allSkills]);
  const slashOpen = slashQuery !== null && !slashDismissed && slashSuggestions.length > 0;
  // Resets the selection when the list changes; re-arms the popup when
  // leaving the bare-slash state (send, space, deletion).
  useEffect(() => { setSlashSel(0); }, [slashQuery]);
  useEffect(() => { if (slashQuery === null) setSlashDismissed(false); }, [slashQuery]);
  const acceptSlash = useCallback((id: string) => {
    const here = slashHere;
    if (!here) return;
    const { text: next, caret: at } = applySlash(input, caret, here, id);
    setInput(next);
    setCaret(at);
    setSlashDismissed(true);
    // The caret goes back where the insertion ended, not at the end of the
    // message: picking a skill mid-sentence must leave the rest of it alone.
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (ta) { ta.focus(); ta.setSelectionRange(at, at); }
    });
  }, [slashHere, caret, input]);
  // Robust Escape: a CAPTURE-phase listener intercepts Escape before any
  // parent (drawer/Radix which would otherwise close instead of the
  // popup) and stops its propagation. The textarea's onKeyDown handler
  // isn't enough when an ancestor captures the key upstream.
  useEffect(() => {
    if (!slashOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSlashDismissed(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [slashOpen]);
  return { setCaret, slashOpen, slashSuggestions, slashSel, setSlashSel, setSlashDismissed, acceptSlash };
}
