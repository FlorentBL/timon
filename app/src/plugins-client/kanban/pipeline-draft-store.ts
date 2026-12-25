/**
 * The editor's unsaved drafts and its running write, kept for the life of the
 * document.
 *
 * Some ways out of the page cannot be questioned: the browser's Back and
 * Forward inside the app, and a move the app makes itself (`router.push`).
 * The App Router gives a page no way to hold them, so the page unmounts and
 * its state goes with it. The drafts live here instead, and the editor opens
 * on them again when the person comes back: nothing is lost, and the list
 * still marks what is not saved. A full exit (reload, closed tab) ends the
 * document, which `beforeunload` asks about.
 *
 * A write started before the page unmounted still ends here: what it stored
 * is reconciled with these drafts, not with the state of an editor that is
 * gone, so a created pipeline does not come back as a draft to create twice.
 * An editor mounted meanwhile sees the write running and waits for it.
 *
 * They belong to one account: an editor mounted for another one starts empty,
 * and a write that ends for an account no longer kept changes nothing.
 *
 * Keyed by pipeline id in a `Map`, never a plain object: an id comes from a
 * name the person chose, and `constructor` would read `Object.prototype`.
 */
import type { KanbanPipelineView } from './pipeline-types';

export type Drafts = ReadonlyMap<string, KanbanPipelineView>;

const NONE: Drafts = new Map();

let owner: string | null = null;
let drafts: Drafts = NONE;
let writing: string | null = null;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`. */
export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The drafts `who` keeps, or none: the same object until they change. */
export function keptDrafts(who: string): Drafts {
  return owner === who ? drafts : NONE;
}

/** Changes the drafts of `who`; another account's kept drafts are replaced. */
export function updateDrafts(who: string, change: (all: Drafts) => Drafts): void {
  const next = change(keptDrafts(who));
  if (owner === who && next === drafts) return;
  if (owner !== who && next.size === 0) return;
  owner = who;
  drafts = next.size ? next : NONE;
  changed();
}

/** A write of `who` is running. */
export function isWriting(who: string): boolean {
  return writing === who;
}

/** Starts a write of `who`: false while one is already running. */
export function beginWrite(who: string): boolean {
  if (writing !== null) return false;
  writing = who;
  changed();
  return true;
}

export function endWrite(who: string): void {
  if (writing !== who) return;
  writing = null;
  changed();
}

export function resetKeptDraftsForTests(): void {
  owner = null;
  drafts = NONE;
  writing = null;
  changed();
}
