'use client';

/**
 * What the Workspaces view shows, loaded once for whoever paints it: the
 * grid of the view on a wide screen, the carousel of the canvas's drawer on
 * a phone. The workspaces, their projects and agents, the dialog a card
 * opens and the deletion it asks for.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { useCan } from '@/hooks/use-me';
import { AGENTS_CHANGED_EVENT } from '@/lib/agents-changed';
import { resolveHierarchy } from '@/lib/hierarchy';
import { t } from '@/lib/i18n';
import type { PoleRecord } from './agents-client';
import { sharedGet } from '@/lib/shared-read';
import { deletePole } from './hierarchy-actions';
import type { WorkspaceData, WorkspaceDialog, WorkspaceMembers } from './workspace-card';
import { NO_WORKSPACE } from './workspace-selection';

/**
 * `onChanged` runs once a workspace is deleted: the hook's own reload by
 * default, a broadcast where another view (the canvas under a drawer) must
 * hear of it too.
 */
export function useWorkspaceDirectory({ onChanged }: { onChanged?: () => void } = {}) {
  const canManage = useCan('projects:manage') === true;
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState<WorkspaceDialog | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reload = useCallback(() => {
    setFailed(false);
    setRevision((current) => current + 1);
  }, []);

  useEffect(() => {
    window.addEventListener(AGENTS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(AGENTS_CHANGED_EVENT, reload);
  }, [reload]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: 'no-store', signal: controller.signal } as const;
    async function load() {
      try {
        const responses = await Promise.all([
          fetch('/api/ui/workspaces', options),
          fetch('/api/ui/projects', options),
          sharedGet('/api/ui/agents', { signal: controller.signal }),
        ]);
        const [workspaces, projects, agents] = await Promise.all(responses.map((response) => {
          if (!response.ok) throw new Error(`Request failed (${response.status})`);
          return response.json();
        }));
        if (!controller.signal.aborted) setData({ workspaces: workspaces.workspaces, projects: projects.projects, agents: agents.agents });
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  const directory = useMemo(() => {
    if (!data) return null;
    const { workspaceOfProject, workspaceOfLead } = resolveHierarchy(data.agents, data.workspaces, null);
    const byWorkspace = new Map<string, WorkspaceMembers>(
      [NO_WORKSPACE, ...data.workspaces.map((workspace) => workspace.slug)]
        .map((slug) => [slug, { projects: [], agents: [] }]),
    );
    for (const project of data.projects) {
      const slug = project.slug.toLowerCase();
      byWorkspace.get(workspaceOfProject.get(slug) ?? NO_WORKSPACE)?.projects.push(project);
    }
    for (const agent of data.agents) {
      const slug = workspaceOfLead.get(agent.name) ?? workspaceOfProject.get(agent.project?.toLowerCase() ?? '') ?? NO_WORKSPACE;
      byWorkspace.get(slug)?.agents.push(agent);
    }
    return { byWorkspace };
  }, [data]);

  const remove = async (workspace: PoleRecord) => {
    setDeleting(true);
    try {
      if (await deleteWorkspaceAfterConfirm(workspace)) (onChanged ?? reload)();
    } finally {
      setDeleting(false);
    }
  };

  return { canManage, data, failed, reload, directory, dialog, setDialog, deleting, remove };
}

/**
 * Asks before deleting a workspace, deletes it and says how it went. True
 * once it is gone: the caller reloads what showed it.
 */
export async function deleteWorkspaceAfterConfirm(workspace: PoleRecord): Promise<boolean> {
  const accepted = await confirmAction({
    title: t('agentsViews.deleteWorkspace', { name: workspace.name }),
    description: t('agentsViews.deleteWorkspaceDescription'),
    confirmLabel: t('confirmDialog.delete'),
    destructive: true,
  });
  if (!accepted) return false;
  const error = await deletePole(workspace.slug);
  if (error) {
    toast.error(t('agentsPage.actionFailed', { error }));
    return false;
  }
  toast.success(t('agentsViews.workspaceDeleted', { name: workspace.name }));
  return true;
}
