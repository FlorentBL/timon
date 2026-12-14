/**
 * A project's git state, as its line, the panel and the health read it.
 */

import type { ReactNode } from 'react';
import type { ProjectSignalProblem } from '@/components/project-signal/problems';
import { t } from '@/lib/i18n';
import type { GitRemote } from '@/lib/git-store';
import { cwdValue } from '@/app/agents-grid/cwd-value';
import type { PastilleTone, Signal } from './signal';

export function gitSignal(git: GitRemote | null): Signal {
  if (!git) return { tone: 'idle', text: '…' };
  if (git.state === 'no-cwd') return { tone: git.cwd_error ? 'warn' : 'idle', text: cwdValue(git) };
  if (git.state === 'not-a-repo') return { tone: 'idle', text: t('agentsGrid.notGitRepository') };
  if (git.state === 'no-remote') {
    return { tone: 'alert', text: git.has_commits ? t('agentsGrid.unpublishedLocalOnly') : t('agentsGrid.unpublishedNoCommits') };
  }
  const pending = git.ahead ?? 0;
  const text = [
    git.branch ?? '—',
    pending > 0 ? t('agentsGrid.pendingPush', { count: pending }) : t('agentsGrid.upToDate', { age: '' }),
    git.dirty ? t('agentsGrid.uncommitted', { count: git.dirty }) : null,
  ].filter(Boolean).join(' · ');
  return { tone: pending > 0 ? 'warn' : 'ok', text };
}

export function gitDetail(git: GitRemote | null): string {
  if (!git) return '…';
  if (git.state === 'no-cwd') return cwdValue(git);
  if (git.state === 'not-a-repo') return t('agentsGrid.notGitRepository');
  if (git.state === 'no-remote') {
    return git.has_commits ? t('agentsGrid.unpublishedLocalOnly') : t('agentsGrid.unpublishedNoCommits');
  }
  const pending = git.ahead ?? 0;
  // The remote is only named when there is room for confusion.
  const namedRemote =
    git.remote_name && (git.remote_count > 1 || git.remote_name !== 'origin') ? git.remote_name : null;
  return [
    git.branch ?? '—',
    pending > 0 ? t('agentsGrid.pendingPush', { count: pending }) : t('agentsGrid.upToDate', { age: '' }),
    namedRemote,
    git.dirty ? t('agentsGrid.uncommitted', { count: git.dirty }) : null,
  ].filter(Boolean).join(' · ');
}

/** The short text of the git pastille: the branch and what it has to push, or "unpublished". */
export function gitShort(git: GitRemote | null): string | null {
  if (!git) return null;
  if (git.state === 'no-remote' && git.has_commits) return t('agentsGrid.card.unpublished');
  if (git.state !== 'ahead' && git.state !== 'synced' && git.state !== 'no-upstream') return null;
  const ahead = git.ahead ?? 0;
  return [git.branch, ahead > 0 ? `↑${ahead}` : null].filter(Boolean).join(' ') || null;
}

export function gitTone(git: GitRemote | null): PastilleTone {
  if (!git || git.state === 'not-a-repo') return 'neutral';
  if (git.state === 'no-cwd') return git.cwd_error ? 'warn' : 'neutral';
  if (git.state === 'no-remote') return git.has_commits ? 'alert' : 'neutral';
  return (git.ahead ?? 0) > 0 ? 'warn' : 'ok';
}

/** The state a git line says on one row: the branch, then up to date, `↑N` or unpublished, then the files changed. */
export function gitLineText(git: GitRemote): string {
  if (git.state === 'no-cwd') return cwdValue(git);
  const dirty = git.dirty ? t('agentsGrid.uncommitted', { count: git.dirty }) : null;
  if (git.state === 'no-remote') {
    return [git.branch, git.has_commits ? t('agentsGrid.card.unpublished') : t('agentsGrid.unpublishedNoCommits'), dirty].filter(Boolean).join(' · ');
  }
  const ahead = git.ahead ?? 0;
  return [git.branch ?? '—', ahead > 0 ? `↑${ahead}` : t('agentsGrid.upToDate', { age: '' }), dirty].filter(Boolean).join(' · ');
}

/** A repository with a remote: push and fetch are offered. */
export function hasRemote(git: GitRemote | null): boolean {
  return git?.state === 'ahead' || git?.state === 'synced' || git?.state === 'no-upstream';
}

/** The gestures the git line's problems offer, as its occupant holds them. */
export type GitGestures = {
  push: () => unknown;
  publish: () => unknown;
  /** Why push and fetch are refused here (a missing right), or `null`. */
  pushRefusal: string | null;
  /** Why publishing is refused here (a missing right, no `gh`, no commit), or `null`. */
  publishRefusal: string | null;
  icons: { push: ReactNode; publish: ReactNode };
};

/**
 * What a project's git asks of a person: commits to push (a branch never
 * pushed included), and a repository with commits never published. Nothing
 * is pushed for several projects at once: each push is confirmed on its own.
 */
export function gitProblems(git: GitRemote | null, gestures: GitGestures): ProjectSignalProblem[] {
  const problems: ProjectSignalProblem[] = [];
  if (!git) return problems;
  const ahead = git.ahead ?? 0;
  // The card offers a push on every state that has a remote: `ahead`, and a branch never pushed.
  if (hasRemote(git) && ahead > 0) {
    problems.push({
      kind: 'push', tone: 'attention', count: ahead, order: 20, icon: gestures.icons.push,
      label: t('agentsGrid.card.problem.gitPush', { count: ahead }),
      action: { label: t('agentsGrid.gitPush', { count: ahead }), run: gestures.push, refusal: gestures.pushRefusal },
      groupLabel: (projects, total) => `${t('agentsGrid.band.box.gitPush', { count: projects })} · ${t('agentsGrid.band.box.commits', { count: total })}`,
    });
  }
  // Nothing to publish before the first commit: an empty repository is not a gap.
  if (git.state === 'no-remote' && git.has_commits) {
    problems.push({
      kind: 'unpublished', tone: 'broken', order: 40, icon: gestures.icons.publish,
      label: t('agentsGrid.card.problem.gitUnpublished'),
      action: { label: t('agentsGrid.createRemoteAndPush'), run: gestures.publish, refusal: gestures.publishRefusal },
      groupLabel: (projects) => t('agentsGrid.band.box.gitUnpublished', { count: projects }),
    });
  }
  return problems;
}
