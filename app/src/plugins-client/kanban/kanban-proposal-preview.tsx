'use client';

/**
 * What an agent's proposal of a Kanban pipeline or step template shows on its
 * card in the conversation (`components/chat/kanban-proposal-kind.tsx`):
 *
 * - a pipeline: the editor's canvas, read-only (arrows, backward ones
 *   included, and visit budgets), then each step's runner or the person it
 *   waits for, its models (the fallback ones too, when it sets or turns
 *   them off), and the steps that write on a remote;
 * - a step template: who runs it, its models and fallback ones, instructions,
 *   contract, proofs;
 * - a change: what differs from the version it was proposed against.
 *
 * Nothing here writes: the daemon stores the proposal on the person's click.
 */
import type { ReactElement, ReactNode } from 'react';
import { t } from '@/lib/i18n';
import { proofText, visitBudget } from './pipeline-editor-model';
import type { PipelineEditorValue } from './pipeline-editor-context';
import { AssigneeName, Canvas, modelText, runnerText, stepTitle } from './product-pipeline-editor';
import { defaultRepositoryOf } from './agent-type-model';
import { agentTypeLabel } from './pipeline-step-editing';
import {
  fallbackLabel, isExpired, pipelineDiff, proposedPipelineView, templateDiff, type KanbanProposal, type PipelineProposal, type TemplateProposal,
} from './kanban-proposal-model';
import { isDaemonRunKind, isPluginStepKind, type KanbanPipelineView, type PipelineOutputField } from './pipeline-types';

const noop = () => {};
const NO_EXTENSIONS = { kinds: [], proofs: [] };

/** The editor's value for a canvas nobody edits. */
function readOnlyEditor(pipeline: KanbanPipelineView): PipelineEditorValue {
  return {
    pipelines: [pipeline], loading: false, error: null, selected: pipeline, select: noop, selectedStepId: null, selectStep: noop,
    project: null, agents: {}, extensions: NO_EXTENSIONS, canEdit: false, readOnly: true, reload: async () => {},
    dirty: false, dirtyIds: [], edit: noop, save: async () => false, discard: noop, resolveConflict: async () => false,
    create: noop, duplicate: async () => false, remove: async () => false, saving: false, conflict: false, writeError: null, issues: [],
  };
}

function Block({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex flex-col gap-1">
      <h4 className="m-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

function Line({ children, ...data }: { children: ReactNode } & Record<`data-${string}`, string | undefined>): ReactElement {
  return <p {...data} className="m-0 rounded-md bg-muted/50 px-2.5 py-1.5 text-[12px] [overflow-wrap:anywhere]">{children}</p>;
}

function fieldText(field: PipelineOutputField): string {
  return field.type === 'enum'
    ? t('kanbanPipelines.fieldType.enumOf', { values: field.values.join(' · ') })
    : t(`kanbanPipelines.fieldType.${field.type}`);
}

/** The fallback models, said only when the step sets them (or turns them off). */
function Fallback({ choice }: { choice: { fallbackBackend?: string; fallbackModel?: string } }): ReactElement | null {
  const label = fallbackLabel(choice);
  return label ? <span data-proposal-fallback>{' · '}{t(label.key, label.vars)}</span> : null;
}

function Expired({ proposal }: { proposal: KanbanProposal }): ReactElement | null {
  return isExpired(proposal) ? <p data-proposal-expired className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.proposal.expired')}</p> : null;
}

function PipelineChanges({ proposal }: { proposal: PipelineProposal }): ReactElement | null {
  if (proposal.op !== 'update' || !proposal.before) return null;
  const diff = pipelineDiff(proposal.before, proposal.proposed);
  const lines: { key: string; text: string }[] = [];
  if (diff.renamed) lines.push({ key: 'renamed', text: t('kanbanPipelines.proposal.renamed', { from: proposal.before.name }) });
  if (diff.added.length) lines.push({ key: 'added', text: t('kanbanPipelines.proposal.added', { steps: diff.added.join(', ') }) });
  if (diff.removed.length) lines.push({ key: 'removed', text: t('kanbanPipelines.proposal.removed', { steps: diff.removed.join(', ') }) });
  if (diff.changed.length) lines.push({ key: 'changed', text: t('kanbanPipelines.proposal.changed', { steps: diff.changed.join(', ') }) });
  if (diff.landing) lines.push({ key: 'landing', text: t('kanbanPipelines.proposal.landingChanged') });
  if (!diff.added.length && !diff.removed.length && !diff.changed.length) lines.push({ key: 'same', text: t('kanbanPipelines.proposal.stepsUnchanged') });
  return (
    <Block title={t('kanbanPipelines.proposal.changes', { version: proposal.baseVersion ?? proposal.before.version })}>
      {lines.map((line) => <Line key={line.key} data-proposal-diff={line.key}>{line.text}</Line>)}
    </Block>
  );
}

function runsText(step: KanbanPipelineView['steps'][number]): ReactNode {
  if (step.kind === 'human') return <AssigneeName assignee={step.assignee} card />;
  if (isPluginStepKind(step.kind) || isDaemonRunKind(step.kind)) return t('kanbanPipelines.runnerDaemon');
  return runnerText(step, {});
}

export function PipelineProposalPreview({ proposal }: { proposal: PipelineProposal }): ReactElement {
  const pipeline = proposedPipelineView(proposal);
  return (
    <div data-kanban-proposal="pipeline" className="flex min-w-0 flex-col gap-3 text-[13px]">
      <PipelineChanges proposal={proposal} />
      {/* The editor's canvas, read-only: it scrolls inside the card rather than widening the conversation. */}
      <div data-proposal-canvas className="max-h-[440px] overflow-auto rounded-lg bg-muted/30 [container-type:inline-size]">
        <Canvas pipeline={pipeline} editor={readOnlyEditor(pipeline)} />
      </div>
      <Block title={t('kanbanPipelines.proposal.steps')}>
        {pipeline.steps.map((step) => {
          const agentRun = step.kind !== 'human' && !isDaemonRunKind(step.kind);
          return (
            <Line key={step.id} data-proposal-step={step.id}>
              <span className="font-medium">{stepTitle(step)}</span>
              {' · '}{runsText(step)}
              {agentRun && <>{' · '}{t('kanbanPipelines.proposal.models', { models: modelText(step) })}</>}
              {agentRun && <Fallback choice={step} />}
              {step.scope === 'part' && <>{' · '}{t('kanbanPipelines.badge.visits', { max: visitBudget(step) })}</>}
            </Line>
          );
        })}
      </Block>
      {proposal.remoteSteps.length > 0 && (
        <p data-proposal-remote className="m-0 rounded-md bg-[hsl(var(--warning)/0.12)] px-2.5 py-1.5 text-[12px]">
          {t('kanbanPipelines.proposal.remoteWrites', { steps: proposal.remoteSteps.join(', ') })}
        </p>
      )}
      <Expired proposal={proposal} />
    </div>
  );
}

export function TemplateProposalPreview({ proposal }: { proposal: TemplateProposal }): ReactElement {
  const tpl = proposal.proposed;
  const human = tpl.executor === 'human';
  const changed = proposal.op === 'update' && proposal.before ? templateDiff(proposal.before, tpl) : null;
  const fields = Object.entries(tpl.output ?? {});
  const models = [tpl.backend, tpl.model].filter(Boolean).join(' · ') || t('kanbanPipelines.inspector.modelFromAgent');
  return (
    <div data-kanban-proposal="step" className="flex min-w-0 flex-col gap-3 text-[13px]">
      {changed && (
        <Block title={t('kanbanPipelines.proposal.changes', { version: proposal.baseVersion ?? proposal.before?.version ?? 0 })}>
          <Line data-proposal-diff="fields">
            {changed.length ? t('kanbanPipelines.proposal.fieldsChanged', { fields: changed.join(', ') }) : t('kanbanPipelines.proposal.fieldsUnchanged')}
          </Line>
        </Block>
      )}
      <Block title={t('kanbanPipelines.agentType.label')}>
        <Line data-proposal-runs={tpl.executor}>
          {human
            ? <AssigneeName assignee={tpl.assignee} card />
            : <>
                {tpl.agentType !== undefined && tpl.kind === undefined
                  // A template written now: its agent type and what it does to the repository.
                  ? <>
                      {agentTypeLabel(tpl.agentType)}{' · '}
                      {t(`kanbanPipelines.repository.option.${tpl.repository ?? defaultRepositoryOf(tpl.agentType)}`)}
                    </>
                  : <>
                      {t(`kanbanPipelines.kind.${tpl.kind ?? 'code'}`)}{' · '}
                      {runnerText({ role: tpl.runner?.role ?? tpl.kind ?? 'code', agent: tpl.runner?.agent }, {})}
                    </>}
                {' · '}{t('kanbanPipelines.proposal.models', { models })}
                <Fallback choice={tpl} />
              </>}
        </Line>
      </Block>
      {tpl.instructions && (
        <Block title={t('kanbanPipelines.inspector.instructions')}>
          <p className="m-0 line-clamp-6 whitespace-pre-wrap rounded-md bg-muted/50 px-2.5 py-1.5 text-[12px] text-muted-foreground">{tpl.instructions}</p>
        </Block>
      )}
      <Block title={t('kanbanPipelines.inspector.handsOver')}>
        {fields.length
          ? fields.map(([name, field]) => <Line key={name} data-output-field={name}><span className="font-medium">{name}</span>{' · '}{fieldText(field)}</Line>)
          : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.handsOverEmpty')}</p>}
      </Block>
      <Block title={t('kanbanPipelines.leavesWhen')}>
        {tpl.proof.length
          ? tpl.proof.map((proof, i) => {
              const { key, vars } = proofText(proof);
              return <Line key={i} data-proof={proof.id}>{t(key, vars)}</Line>;
            })
          : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.noProof')}</p>}
      </Block>
      <Expired proposal={proposal} />
    </div>
  );
}
