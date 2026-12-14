'use client';

import { useCallback, useEffect, useState } from 'react';
import { agentsViews, resolveAgentsView, type AgentsViewEntry } from '@/lib/agents-views';
import { fetchMe } from '@/lib/auth';
import { workspaceOwnerOf } from '@/lib/machines/acting-account';
import { machineLocalStorage } from '@/lib/machines/machine-storage';
import { useSlotEntries } from '@/lib/plugin-host/render';
import { AGENTS_CANVAS_STYLE_SLOT, type SlotEntry } from '@/lib/plugin-host/slots';

export const canvasStyleStorageKey = (owner: string) => `timon:agents-canvas-style:${owner}`;

export type CanvasStyleChoice = {
  /** Every style of the `agents.canvas.style` slot, in the menu's order. */
  styles: readonly AgentsViewEntry[];
  selected: AgentsViewEntry | null;
  /** The slot entry of the selected style: its component and its plugin. */
  entry: SlotEntry | null;
  selectStyle(key: string): void;
};

/** The canvas style on screen: the one this account picked on this machine, else the slot's fallback. */
export function useCanvasStyleChoice(): CanvasStyleChoice {
  const entries = useSlotEntries(AGENTS_CANVAS_STYLE_SLOT);
  const styles = agentsViews(entries);
  const [choice, setChoice] = useState<{ owner: string | null; key: string | null }>({ owner: null, key: null });
  const selected = resolveAgentsView(styles, choice.key);
  const entry = entries.find((candidate) => candidate.key === selected?.key) ?? null;
  useEffect(() => {
    let current = true;
    void fetchMe().then((me) => {
      const owner = workspaceOwnerOf(me);
      if (!owner || !current) return;
      let key: string | null = null;
      try { key = machineLocalStorage()?.getItem(canvasStyleStorageKey(owner)) ?? null; } catch { /* storage blocked */ }
      setChoice((previous) => ({ owner, key: previous.key ?? key }));
    }).catch(() => {});
    return () => { current = false; };
  }, []);
  useEffect(() => {
    if (!choice.owner || !choice.key) return;
    try { machineLocalStorage()?.setItem(canvasStyleStorageKey(choice.owner), choice.key); } catch { /* storage blocked */ }
  }, [choice]);
  const selectStyle = useCallback((key: string) => setChoice((previous) => ({ ...previous, key })), []);
  return { styles, selected, entry, selectStyle };
}
