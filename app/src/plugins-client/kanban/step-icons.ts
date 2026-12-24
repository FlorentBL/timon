/**
 * The icons a step template may name, and what each draws: shared by the
 * step library, the canvas's "+" and the cards of the steps made from a
 * template.
 */
import {
  BookOpen, Bug, Code2, FileText, GitMerge, Rocket, SearchCheck, ShieldCheck, Shapes, User, type LucideIcon,
} from 'lucide-react';
import { defaultRepositoryOf } from './agent-type-model';
import type { StepTemplateBody } from './step-library-api';

export const STEP_ICONS: Readonly<Record<string, LucideIcon>> = {
  code: Code2, 'search-check': SearchCheck, 'git-merge': GitMerge, 'book-open': BookOpen, user: User,
  'shield-check': ShieldCheck, 'file-text': FileText, bug: Bug, rocket: Rocket,
};

/** The icon a template draws: the one it names, else its executor's or kind's. */
export function templateIcon(tpl: Pick<StepTemplateBody, 'icon' | 'executor' | 'kind' | 'agentType' | 'repository'>): LucideIcon {
  if (tpl.icon && STEP_ICONS[tpl.icon]) return STEP_ICONS[tpl.icon]!;
  if (tpl.executor === 'human') return User;
  if (tpl.kind) return { code: Code2, review: SearchCheck, merge: GitMerge, doc: BookOpen, chore: Shapes }[tpl.kind];
  const repository = tpl.repository ?? (tpl.agentType ? defaultRepositoryOf(tpl.agentType) : 'writes_worktree');
  return { none: Shapes, reads_worktree: SearchCheck, writes_worktree: Code2, merges_branch: GitMerge }[repository];
}
