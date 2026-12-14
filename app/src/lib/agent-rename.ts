import { toast } from 'sonner';
import { TRIGGERS_ROUTE } from '@/plugins-client/triggers/model';
import { announceAgentRenamed, announceAgentsChanged } from './agents-changed';
import { apiErrorMessage, parseApiError } from './api-error';
import { t } from './i18n';
import { activeMachineId } from './machines/machine-storage';

/**
 * What `POST /api/agents/:name/rename` left for a person to read: the triggers
 * whose filter it could not carry over, and what else it could not move. Read
 * defensively: the rename has happened, a malformed answer must not undo a Save.
 */
export type RenameFollowUps = { triggers: string[]; warnings: string[] };

export function renameFollowUps(body: unknown): RenameFollowUps {
  const answer = (body && typeof body === 'object' ? body : {}) as { triggers_to_check?: unknown; warnings?: unknown };
  const triggers = Array.isArray(answer.triggers_to_check)
    ? answer.triggers_to_check.flatMap((item: unknown) => {
        const name = item && typeof item === 'object' ? (item as { name?: unknown }).name : undefined;
        return typeof name === 'string' ? [name] : [];
      })
    : [];
  const warnings = Array.isArray(answer.warnings)
    ? answer.warnings.filter((w: unknown): w is string => typeof w === 'string')
    : [];
  return { triggers, warnings };
}

export async function renameAgent(oldName: string, newName: string): Promise<void> {
  const machineId = activeMachineId();
  const response = await fetch(`/api/ui/agents/${encodeURIComponent(oldName)}/rename`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ newName }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = parseApiError(body);
    // The daemon names the agent that holds the name, which may differ from
    // what was typed by case or normalisation.
    const taken = error?.code === 'agent_rename_refused' ? /^agent "([^"]+)" already exists$/.exec(error.message) : null;
    if (taken) throw new Error(t('agentsPage.renameTaken', { name: taken[1] ?? newName }));
    throw new Error(apiErrorMessage(body, { status: response.status }));
  }
  announceAgentRenamed({ oldName, newName }, machineId);
  const { triggers, warnings } = renameFollowUps(body);
  if (triggers.length) {
    toast.warning(t('agentsPage.renameTriggersToCheck', {
      old: oldName, name: newName, count: triggers.length, names: triggers.join(', '),
    }), {
      duration: 20_000,
      action: { label: t('agentsPage.renameOpenTriggers'), onClick: () => window.location.assign(`${TRIGGERS_ROUTE}?tab=events`) },
    });
  }
  for (const warning of warnings) toast.warning(warning, { duration: 20_000 });
}

/**
 * Writes the name people read (`config.display_name`); `null` gives the agent
 * its identifier back. The identifier does not move: nothing that addresses
 * the agent (a route, a message, a trigger) has to follow, so there is nothing
 * to warn about, only the open views to refresh.
 */
export async function saveAgentDisplayName(agent: string, displayName: string | null): Promise<void> {
  const response = await fetch(`/api/ui/agents/${encodeURIComponent(agent)}/config`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ display_name: displayName }),
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new Error(apiErrorMessage(body, { status: response.status }));
  }
  announceAgentsChanged();
}
