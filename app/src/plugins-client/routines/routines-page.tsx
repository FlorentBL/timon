'use client';

/**
 * The routine editor: a schedule that hands a task to an agent through the
 * Kanban (`/api/routines`). The Triggers page lists routines with every other
 * automation and opens this dialog for them; it reads like the trigger
 * editor — a name, When, Then — with the fields only a routine has (task type,
 * project, MCP servers).
 */

import { useAgentLabels } from '@/lib/agent-label';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { t } from '@/lib/i18n';
import { responseErrorMessage } from '@/lib/api-error';
import { ChipToggles } from '@/components/task-form/task-form-parts';
import { parseJsonList } from '@/components/task-form/task-form-model';
import type { RoutineRow } from '../triggers/automations';
import { strictTypeMatters } from '../triggers/model';
import { TriggerModal, TriggerModalTitle } from '../triggers/modal';
import { PICKER_INPUT, SchedulePicker, type ScheduleValue } from '../triggers/schedule-picker';
import { cn } from '@/lib/utils';
import { pickableServers, type AccountConnectorsState } from '@/lib/account-connectors';

type Agent = { name: string; project?: string | null; role?: string | null };
type McpSummary = { id: string; source?: string };

const TASK_TYPES = ['code', 'review', 'merge', 'research', 'doc', 'chore'] as const;
const LABEL = 'mb-1 block text-[12px] text-muted-foreground';
const BLOCK = 'rounded-xl bg-muted/50 px-3.5 py-3';
const BLOCK_TITLE = 'mb-2.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground';

export function RoutineDialog({
  agents,
  routine,
  onSaved,
  onClose,
}: {
  agents: Agent[];
  routine?: RoutineRow | null;
  /** The routine's id, once the daemon kept it. */
  onSaved: (id: string | null) => void;
  onClose: () => void;
}) {
  const labelOf = useAgentLabels();
  const isEdit = !!routine;
  const [name, setName] = useState(routine?.name ?? '');
  const [agent, setAgent] = useState(routine?.agent_name ?? agents[0]?.name ?? '');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [taskType, setTaskType] = useState(routine?.task_type ?? 'chore');
  const [schedule, setSchedule] = useState<ScheduleValue>({ cron: routine?.cron_expr ?? '0 9 * * *', problem: null });
  const [project, setProject] = useState(routine?.project ?? '');
  const [enabled, setEnabled] = useState(routine ? routine.enabled === 1 : true);
  const [strictAgent, setStrictAgent] = useState(routine?.strict_agent === 1);
  const [mcpServers, setMcpServers] = useState<string[]>(() => parseJsonList(routine?.extra_mcp_servers));
  const [mcps, setMcps] = useState<{ servers?: McpSummary[]; account_connectors?: AccountConnectorsState }>({});
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // The agent list arrives after the dialog may have opened: a new routine takes the first agent then.
  useEffect(() => {
    if (!agent && agents[0]) setAgent(agents[0].name);
  }, [agent, agents]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/ui/mcp', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() as Promise<{ servers?: McpSummary[]; account_connectors?: AccountConnectorsState }> : {}))
      .catch(() => ({}))
      .then((j) => { if (!cancelled) setMcps(j); });
    return () => { cancelled = true; };
  }, []);

  // Kept on an agent the type does not route (strict, orchestrator or no typed
  // role), the tasks run whatever their type: the menu goes, its value stays
  // and is saved as it was, and comes back with the switch off.
  const agentRow = agents.find((a) => a.name === agent);
  const showType = !strictAgent || strictTypeMatters(agentRow ? agentRow.role ?? null : undefined);

  function toggleMcp(id: string) {
    setMcpServers((list) => (list.includes(id) ? list.filter((v) => v !== id) : [...list, id]));
  }

  async function submit(e: { preventDefault(): void }) {
    e.preventDefault();
    if (!name.trim() || !agent || !prompt.trim() || !schedule.cron) return;
    setSaving(true);
    setServerError(null);
    try {
      const body = {
        name: name.trim(),
        agent_name: agent,
        prompt: prompt.trim(),
        task_type: taskType,
        cron_expr: schedule.cron,
        project: project.trim() || null,
        enabled,
        strict_agent: strictAgent,
        extra_mcp_servers: mcpServers,
      };
      const res = await fetch(
        isEdit ? `/api/ui/routines/${encodeURIComponent(routine!.id)}` : '/api/ui/routines',
        {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        throw new Error(await responseErrorMessage(res, t('routinesPage.failed', { status: res.status })));
      }
      const saved = await res.json().catch(() => null) as { id?: string; routine?: { id?: string } } | null;
      toast.success(t(isEdit ? 'routinesPage.updated' : 'routinesPage.created'));
      onSaved(routine?.id ?? saved?.routine?.id ?? saved?.id ?? null);
      onClose();
    } catch (err) {
      // Shown beside Save, like the trigger editor: a refusal (a strict agent
      // that cannot run these tasks) names what to change in this form.
      setServerError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <TriggerModal onClose={onClose}>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" data-routine-dialog="">
        <div className="mb-3 flex items-center justify-between">
          <TriggerModalTitle>{t(isEdit ? 'routinesPage.edit' : 'routinesPage.new')}</TriggerModalTitle>
          <button type="button" onClick={onClose} aria-label={t('routinesPage.close')} className="text-muted-foreground hover:text-foreground">✕</button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto pr-1">
          <div>
            <label htmlFor="routine-name" className={LABEL}>{t('routinesPage.name')}</label>
            <input
              id="routine-name"
              autoFocus required value={name}
              onChange={(e) => setName(e.target.value)}
              className={cn(PICKER_INPUT, 'w-full')}
              placeholder={t('routinesPage.namePlaceholder')}
            />
          </div>

          <section className={BLOCK} aria-label={t('triggersView.sheet.when')}>
            <div className={BLOCK_TITLE}>{t('triggersView.sheet.when')}</div>
            <SchedulePicker cron={schedule.cron ?? routine?.cron_expr ?? '0 9 * * *'} onChange={setSchedule} idPrefix="routine" />
          </section>

          <section className={BLOCK} aria-label={t('triggersView.sheet.then')}>
            <div className={BLOCK_TITLE}>{t('triggersView.sheet.then')}</div>
            <div className={cn('grid gap-2.5', showType && 'sm:grid-cols-[minmax(0,1fr)_10rem]')}>
              <div>
                <label htmlFor="routine-agent" className={LABEL}>{t('routinesPage.agent')}</label>
                <select id="routine-agent" required value={agent} onChange={(e) => setAgent(e.target.value)} className={cn(PICKER_INPUT, 'w-full')}>
                  {agents.map((a) => <option key={a.name} value={a.name}>{labelOf(a.name)}</option>)}
                </select>
              </div>
              {showType && (
                <div>
                  <label htmlFor="routine-type" className={LABEL}>{t('routinesPage.taskType')}</label>
                  <select id="routine-type" value={taskType} onChange={(e) => setTaskType(e.target.value)} className={cn(PICKER_INPUT, 'w-full')}>
                    {TASK_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                </div>
              )}
            </div>
            <label className="mt-2.5 flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-0.5" checked={strictAgent} onChange={(e) => setStrictAgent(e.target.checked)} data-routine-strict="" />
              <span>
                {t('routinesPage.strictAgent')}
                <span className="mt-0.5 block text-[11.5px] leading-relaxed text-muted-foreground">{t('routinesPage.strictAgentHint')}</span>
              </span>
            </label>
            <div className="mt-2.5">
              <label htmlFor="routine-prompt" className={LABEL}>{t('routinesPage.prompt')}</label>
              <textarea
                id="routine-prompt"
                required value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                className={cn(PICKER_INPUT, 'h-auto w-full py-2')}
                placeholder={t('routinesPage.promptPlaceholder')}
              />
            </div>
            <details className="mt-2 text-[12.5px]">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{t('triggersView.routine.more')}</summary>
              <div className="mt-2.5 flex flex-col gap-2.5">
                <div>
                  <label htmlFor="routine-project" className={LABEL}>{t('routinesPage.project')}</label>
                  <input
                    id="routine-project"
                    value={project}
                    onChange={(e) => setProject(e.target.value)}
                    className={cn(PICKER_INPUT, 'w-full')}
                    // i18n-exempt: sample project slug
                    placeholder="timon"
                  />
                </div>
                <div>
                  <span className={LABEL}>{t('routinesPage.mcpServers')}</span>
                  <ChipToggles
                    label={t('routinesPage.mcpServers')}
                    options={pickableServers(mcps, mcpServers).map((m) => m.id)}
                    values={mcpServers}
                    onToggle={toggleMcp}
                    empty={t('routinesPage.noMcpServers')}
                    noMatch={t('routinesPage.noMcpServers')}
                    filter=""
                  />
                  <p className="m-0 mt-1 text-[11.5px] text-muted-foreground">{t('routinesPage.mcpServersHint')}</p>
                </div>
              </div>
            </details>
          </section>

          <label className="flex items-center gap-2 px-1 text-[13px]">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            {t('routinesPage.enabled')}
          </label>
        </div>

        {serverError && <p role="alert" className="mt-3 text-[12px] text-destructive" data-routine-error="">{serverError}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t('routinesPage.cancel')}</Button>
          <Button type="submit" size="sm" disabled={saving || !schedule.cron} data-routine-save="">
            {t(saving ? (isEdit ? 'routinesPage.saving' : 'routinesPage.creating') : (isEdit ? 'routinesPage.save' : 'routinesPage.create'))}
          </Button>
        </div>
      </form>
    </TriggerModal>
  );
}
