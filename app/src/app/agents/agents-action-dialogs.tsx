'use client';

import { useEffect, useState } from 'react';
import { TaskFormModal } from '@/components/task-form-modal';
import { ProjectEditDialog } from '@/components/project-edit-dialog';
import { AGENTS_STRUCTURE_CHANGED_EVENT } from '@/lib/agents-actions';
import { sharedGet } from '@/lib/shared-read';
import { PoleDialog } from './pole-dialog';

export type AgentsActionDialog = 'task' | 'project' | 'workspace';

function refreshStructure() {
  window.dispatchEvent(new Event(AGENTS_STRUCTURE_CHANGED_EVENT));
}

function NewWorkspaceDialog({ onClose }: { onClose: () => void }) {
  const [agents, setAgents] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void sharedGet('/api/ui/agents', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const { agents = [] } = await response.json() as { agents?: { name: string }[] };
        if (!controller.signal.aborted) setAgents(agents.map(({ name }) => name));
      })
      .catch(() => { /* A workspace can be created without a lead. */ });
    return () => controller.abort();
  }, []);
  return <PoleDialog agents={agents} mode="create-workspace" onSaved={refreshStructure} onClose={onClose} />;
}

export function AgentsActionDialogs({ dialog, onClose }: { dialog: AgentsActionDialog; onClose: () => void }) {
  switch (dialog) {
    case 'task': return <TaskFormModal onClose={onClose} />;
    case 'project': return <ProjectEditDialog slug={null} onSaved={refreshStructure} onClose={onClose} />;
    case 'workspace': return <NewWorkspaceDialog onClose={onClose} />;
  }
}
