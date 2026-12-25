'use client';

/**
 * What the occupants of the two pieces several skill screens share are painted
 * for (client API 38): who receives a skill (`skills.recipients`) and the
 * agents it can be given to (`skills.holders`). The host keeps every read,
 * every write and every access check: an occupant places what it is handed.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { AttachmentKind, AttachmentScope } from '@/lib/skill-attachments';

export type SkillRecipient = {
  /** The attachment's id, what `change` and `remove` take. */
  id: number;
  /** What it reaches, in words. */
  label: string;
  /** The project, role or agent it names; `''` at global scope. */
  target: string;
  kind: AttachmentKind;
};

export type SkillRecipientGroup = {
  scope: AttachmentScope;
  /** Whether this account may change or remove the rows of the scope. */
  writable: boolean;
  kinds: AttachmentKind[];
  rows: SkillRecipient[];
};

/** One scope an attachment can be added at. */
export type SkillRecipientScope = {
  scope: AttachmentScope;
  writable: boolean;
  kinds: AttachmentKind[];
  /** The targets still free at this scope; empty at global scope, which has none to name. */
  targets: { id: string; label: string }[];
  /** Global scope already holds the skill: nothing left to add there. */
  taken: boolean;
};

export type SkillRecipientsValue = {
  /** The skill's id. */
  skill: string;
  /** Targets and rights are read only while open. */
  open: boolean;
  toggle: () => void;
  /** How many attachments the skill has; `null` until they are read. */
  count: number | null;
  /** The last read of the attachments failed. */
  failed: boolean;
  /** Widest scope first, a scope without attachments left out. */
  groups: SkillRecipientGroup[];
  /** Every scope, widest first. */
  scopes: SkillRecipientScope[];
  /** Why controls are greyed, already worded; `null` when no right is known missing. */
  locked: string | null;
  busy: boolean;
  /** Why the last `add` was refused, already worded. */
  error: string | null;
  /** Resolves `true` once the attachment is written. */
  add: (scope: AttachmentScope, target: string, kind: AttachmentKind) => Promise<boolean>;
  change: (id: number, kind: AttachmentKind) => void;
  remove: (id: number) => void;
};

export type SkillHolder = {
  /** The agent's name, its id. */
  name: string;
  /** The name people read. */
  label: string;
  role: string | null;
  project: string | null;
  /** A mission of this agent is given the skill today. */
  held: boolean;
  /** Why it has the skill, or not, when its own control does not say it; already worded. */
  note: string | null;
  /** The tools giving the skill would add to it. */
  adds: string[];
  /** The tools it would gain, said of a line that does not have the skill. */
  lacks: string[];
  /** The line's control, drawn by the host. */
  control: ReactNode;
  /** The id of the control, for the `htmlFor` of the agent's name. */
  controlId: string;
};

export type SkillHoldersValue = {
  /** The skill's id. */
  skill: string;
  /** Every agent this account may see, in reading order. */
  agents: SkillHolder[];
};

const RecipientsContext = createContext<SkillRecipientsValue | null>(null);
const HoldersContext = createContext<SkillHoldersValue | null>(null);

export const SkillRecipientsProvider = RecipientsContext.Provider;
export const SkillHoldersProvider = HoldersContext.Provider;

/** Readable by the occupant of `skills.recipients`; `null` elsewhere. */
export function useSkillRecipients(): SkillRecipientsValue | null {
  return useContext(RecipientsContext);
}

/** Readable by the occupant of `skills.holders`; `null` elsewhere. */
export function useSkillHolders(): SkillHoldersValue | null {
  return useContext(HoldersContext);
}
