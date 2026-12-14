'use client';

/**
 * What the occupant of a project's window reads (`project-edit-dialog.tsx`):
 * the project, and the gestures the host keeps. The occupant draws the window
 * (the product's is the project's side panel) and holds the draft; the host
 * reads the record, writes it, deletes the project and settles the fate of
 * its agents, so a replacement never needs a route of the daemon.
 *
 * Internal for now: the slot `project.edit.dialog` is reserved, not declared,
 * and this hook is not exported by `@timon/ui`. Both reach the SDK with the
 * next client API (docs/SDK-COMPAT.md), which also fixes this shape for
 * plugins: until then it may still change.
 */

import { createContext, useContext } from 'react';

/** A project as the window edits it; empty strings for unset fields. */
export type ProjectEditFields = {
  slug: string;
  name: string;
  color: string;
  icon: string;
  workspace: string;
  cwd: string;
  speech: string;
  /** The manual status: `archived`, or anything else a live project carries (empty = none). */
  status: string;
};

/**
 * How a write went: the record as stored once it succeeded, else the field the
 * refusal is about (`null` when it names none) and the words to show under it.
 */
export type ProjectWriteResult =
  | { ok: true; fields: ProjectEditFields }
  | { ok: false; field: keyof ProjectEditFields | null; error: string };

/** The agents a deletion was refused for, and where they could go. */
export type ProjectAgentsFate = { agents: string[]; others: string[] };

/** What happens to those agents: `move` needs `to`, one of `others`. */
export type ProjectAgentsChoice = { mode: 'delete' | 'detach' } | { mode: 'move'; to: string };

export type ProjectEditDialogValue = {
  /**
   * `null` = creation; otherwise the slug of the project being edited. A
   * creation that succeeds turns into the edition of the new project: the
   * window stays open on it.
   */
  slug: string | null;
  /**
   * The tab the window opens on, for the project it was opened on (a tab id of
   * `project-panel/`, e.g. `project`; `settings` is its former name); absent,
   * the first tab.
   */
  initialTab?: string;
  /** The stored record once read (edit only); `null` while it is read, on creation, or when it cannot be read. */
  project: ProjectEditFields | null;
  /** The gesture under way: a write (one or several fields) or the deletion. */
  busy: 'save' | 'delete' | null;
  /**
   * Creates the project from `fields`, or rewrites every field of the one
   * edited; empty fields are left out. A refusal comes back with its field (a
   * refused slug, a name missing, the daemon's refusal), never as a toast: the
   * occupant shows it under the field. The window stays open: on creation,
   * `slug` becomes the new project's.
   */
  save: (fields: ProjectEditFields) => Promise<ProjectWriteResult>;
  /**
   * Writes the fields of `patch` alone on the project edited (edit only; its
   * slug is not one of them, the daemon has no rename). An empty value clears
   * the field, except the name, which is refused. A refusal names the field.
   */
  update: (patch: Partial<Omit<ProjectEditFields, 'slug'>>) => Promise<ProjectWriteResult>;
  /** The last write that succeeded since the window opened, in epoch ms; 0 for none. */
  savedAt: number;
  /**
   * Deletes the project after asking for confirmation (edit only, `null` on
   * creation). When agents are left in it, the daemon refuses and `fate`
   * lists them: the occupant offers the choice and calls `settleFate`.
   */
  remove: (() => Promise<boolean>) | null;
  fate: ProjectAgentsFate | null;
  /** Deletes again with the chosen fate, or drops the question with `null`. */
  settleFate: (choice: ProjectAgentsChoice | null) => Promise<boolean>;
  close: () => void;
};

export const ProjectEditDialogContext = createContext<ProjectEditDialogValue | null>(null);

/** The project the window paints, and its gestures. */
export function useProjectEditDialog(): ProjectEditDialogValue | null {
  return useContext(ProjectEditDialogContext);
}
