import { t } from '@/lib/i18n';
import type { DropPlan } from '@/lib/hierarchy-drop';
import type { MoveSnapshot } from './hierarchy-actions';

export type DropMove = Exclude<DropPlan, { kind: 'none' }>;

/** The question a drop asks before it changes anything, in the words of the change. */
export function dropConfirmText(
  plan: DropMove,
  before: MoveSnapshot,
  projectLabel: (key: string) => string = (key) => key,
  agentName: (name: string) => string = (name) => name,
): string {
  switch (plan.kind) {
    case 'reportsTo':
      return t('agentsPage.confirmReportsTo', { agent: agentName(plan.agent), manager: agentName(plan.manager) });
    case 'moveProject':
      return t('agentsPage.confirmMovePole', {
        project: projectLabel(plan.project),
        from: before.projectPole ?? t('agentsPage.confirmNoPole'),
        to: plan.pole.name,
      });
    case 'joinProject':
      return t('agentsPage.confirmJoinProject', { agent: agentName(plan.agent), project: projectLabel(plan.project) });
  }
}

/** What the toast says once the change is made. */
export function dropDoneText(
  plan: DropMove,
  projectLabel: (key: string) => string = (key) => key,
  agentName: (name: string) => string = (name) => name,
): string {
  switch (plan.kind) {
    case 'reportsTo':
      return t('agentsPage.movedReports', { agent: agentName(plan.agent), manager: agentName(plan.manager) });
    case 'moveProject':
      return t('agentsPage.movedProject', { project: plan.project, pole: plan.pole.name });
    case 'joinProject':
      return t('agentsPage.movedJoinProject', { agent: agentName(plan.agent), project: projectLabel(plan.project) });
  }
}

/** Why a drop does nothing, when the user should be told; null when nothing needs saying. */
export function dropRefusalText(plan: Extract<DropPlan, { kind: 'none' }>): string | null {
  if (plan.reason === 'not-a-project') return t('agentsPage.dropNotProject');
  if (plan.reason === 'not-the-lead') return t('agentsPage.dropNotLead');
  if (plan.reason === 'leads-project') return t('agentsPage.dropLeadsProject');
  if (plan.reason === 'main') return t('agentsPage.dropMainAgent');
  return null;
}
