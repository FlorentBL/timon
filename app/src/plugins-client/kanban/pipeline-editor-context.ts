'use client';

/**
 * `kanban.pipeline.editor`: the editor of the Kanban pipelines, on the
 * `/kanban/pipelines` page — the list, the canvas and the inspector.
 *
 * The page owns the data and the gestures: it reads and writes the pipelines the
 * account may see, keeps the selection, and resolves the roles against the
 * project in context. The occupant of the slot — the product's editor, or a
 * plugin that took it — paints from `usePipelineEditor()` and calls the
 * gestures it is handed; it never talks to the daemon for them.
 *
 * Kept free of the product's editor: `@timon/ui` exports the hook on every page.
 */

import { createContext, useContext } from 'react';
import type { PipelineIssue } from './pipeline-edit-model';
import type { KanbanPipelineView, PipelineExtensions, PipelineLanding, PipelineStepView } from './pipeline-types';

export type PipelineEditorValue = {
  /** Built-ins first, in the daemon's order, then the account's own. */
  pipelines: readonly KanbanPipelineView[];
  /** True until the first read answered. */
  loading: boolean;
  /** Why the list could not be read; null when it was. */
  error: string | null;
  /** The pipeline on the canvas, its unsaved changes included; null while
   *  none is listed. A pipeline not saved yet has version 0. */
  selected: KanbanPipelineView | null;
  select: (id: string) => void;
  /** The step the inspector shows; null while nothing is selected. */
  selectedStepId: string | null;
  selectStep: (id: string) => void;
  /** The project the roles are resolved against; null when none is in context. */
  project: string | null;
  /** Role → the agent that runs it on `project`; empty without a project. */
  agents: Readonly<Record<string, string>>;
  /** The step kinds and proofs plugins provide now; empty while unread. */
  extensions: PipelineExtensions;
  /** The account may create, change and delete its pipelines
   *  (`kanban-pipelines:manage`); false while not known yet. */
  canEdit: boolean;
  /** The selected pipeline cannot be changed here: no right to, or a
   *  built-in (duplicate it to change it). */
  readOnly: boolean;
  /** Reads the list again. Unsaved changes stay. */
  reload: () => Promise<void>;

  // ── Editing (a no-op, answering false, while `canEdit` is false) ─────────
  /** The selected pipeline has changes not saved yet; `selected` shows them. */
  dirty: boolean;
  /** Every pipeline with unsaved changes (the selection can move between them). */
  dirtyIds: readonly string[];
  /** Replaces the selected pipeline's name and steps in its draft, and its
   *  landing when `landing` is given (null: it follows the project again). */
  edit: (next: { name: string; steps: PipelineStepView[]; landing?: PipelineLanding | null }) => void;
  /** Saves the selected draft: a new one is created, an existing one changed
   *  from the version it was read at. False when the API refused it. */
  save: () => Promise<boolean>;
  /** Drops the selected pipeline's unsaved changes. */
  discard: () => void;
  /** Settles the selected pipeline's conflict: reads the list again, and
   *  only once it was read drops the draft that conflicted, that one only.
   *  `saving` holds while it reads. False when the read failed: the draft
   *  and the conflict stay, `writeError` says why. */
  resolveConflict: () => Promise<boolean>;
  /** Starts a new pipeline with no step, not saved until `save` (which refuses it while it has none). */
  create: (name: string) => void;
  /** Copies a pipeline (a built-in or one of the account's) and selects the copy. */
  duplicate: (id: string, name?: string) => Promise<boolean>;
  /** Deletes one of the account's pipelines. The caller confirms first. */
  remove: (id: string) => Promise<boolean>;
  /** A write or a conflict reload is running: `edit` is refused until it
   *  ends, so what was sent is what stays once it is stored. */
  saving: boolean;
  /** The last save of a stored pipeline found it changed elsewhere:
   *  `resolveConflict` to go on. A refused create (409: no free id for its
   *  name) is only a `writeError`: the draft stays, a rename saves it. */
  conflict: boolean;
  /** Why the last write of the selected pipeline was refused; null when none was. */
  writeError: string | null;
  /** The issues of the last refused save, each naming its step and field. */
  issues: readonly PipelineIssue[];
};

const PipelineEditorContext = createContext<PipelineEditorValue | null>(null);

export const PipelineEditorProvider = PipelineEditorContext.Provider;

/** Readable by a plugin that takes the `kanban.pipeline.editor` slot; `null` outside the editor's page. */
export function usePipelineEditor(): PipelineEditorValue | null {
  return useContext(PipelineEditorContext);
}
