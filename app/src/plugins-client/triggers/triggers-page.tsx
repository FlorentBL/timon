'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CalendarClock, ChevronDown, Clock, List, Plus, Search, Webhook, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { useAgentLabels } from '@/lib/agent-label';
import { apiErrorMessage } from '@/lib/api-error';
import { isModuleOn, useCapabilities } from '@/lib/capabilities';
import { t } from '@/lib/i18n';
import { compareText } from '@/lib/intl';
import { cn } from '@/lib/utils';
import { RoutineDialog } from '../routines/routines-page';
import { requestJson, triggerApi } from './api';
import { AgendaView } from './agenda-view';
import { AutomationRows, FilterNav, FilterSelect } from './automation-list';
import { AutomationSheet, type SheetHandlers } from './automation-sheet';
import { filterFromSearch, filterToSearch, groupAutomations, matchesFilter, matchesQuery, type Automation, type RoutineRow, type ViewFilter } from './automations';
import { copyWithToast } from './modal';
import { hookUrl, TRIGGERS_MODULE, type AuthScheme, type TriggerPublic, type TriggerSource, type WebhookConfig } from './model';
import { SecretDialog } from './secret-dialog';
import { JournalDialog, TestDialog } from './test-and-journal';
import { TriggerEditor, type AgentRoles, type SavedTrigger, type WorkflowChoice } from './trigger-editor';
import { useAutomations } from './use-automations';

export { TRIGGERS_MODULE };
export const ROUTINES_MODULE = '@timon/routines';
const WORKFLOWS_MODULE = '@timon/workflows';

type View = 'list' | 'agenda';
type Editing =
  | { kind: 'routine'; routine: RoutineRow | null }
  | { kind: 'trigger'; source: TriggerSource; trigger: TriggerPublic | null };
type Shown = { secret: string; scheme: AuthScheme; url: string | null; outbound?: boolean };

/** The page's state in the address: a link opens the same filter, view and sheet. */
function writeSearch(patch: Record<string, string | null>): void {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) url.searchParams.delete(key); else url.searchParams.set(key, value);
  }
  // `?tab=` was the former tabs': the filter now says the same.
  if ('filter' in patch) url.searchParams.delete('tab');
  window.history.replaceState(null, '', url.toString());
}

function initial(): { filter: ViewFilter; view: View; id: string | null } {
  if (typeof window === 'undefined') return { filter: { kind: 'all' }, view: 'list', id: null };
  const params = new URLSearchParams(window.location.search);
  return { filter: filterFromSearch(window.location.search), view: params.get('view') === 'agenda' ? 'agenda' : 'list', id: params.get('id') };
}

function authOf(trigger: TriggerPublic | null): AuthScheme | null {
  return trigger?.source === 'webhook' && trigger.config ? (trigger.config as WebhookConfig).auth : null;
}

type AgentRow = { name: string; project?: string | null; role?: string | null };

function useAgentNames(): { names: string[]; rows: AgentRow[]; roles: AgentRoles } {
  const [rows, setRows] = useState<AgentRow[]>([]);
  useEffect(() => {
    let alive = true;
    void requestJson<{ agents?: AgentRow[] }>('GET', '/api/ui/agents').then((res) => {
      if (alive && res.ok) setRows(res.data.agents ?? []);
    });
    return () => { alive = false; };
  }, []);
  const roles = useMemo<AgentRoles>(() => new Map(rows.map((row) => [row.name, row.role ?? null])), [rows]);
  return { names: rows.map((row) => row.name), rows, roles };
}

function useWorkflowChoices(on: boolean): WorkflowChoice[] | null {
  const [list, setList] = useState<WorkflowChoice[]>([]);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    void requestJson<{ workflows?: WorkflowChoice[] }>('GET', '/api/ui/workflows').then((res) => {
      if (alive && res.ok) setList((res.data.workflows ?? []).map((w) => ({ id: w.id, name: w.name, published_version: w.published_version })));
    });
    return () => { alive = false; };
  }, [on]);
  return on ? list : null;
}

/** Minute-precise "now" for the relative dates and the agenda, refreshed while the page is open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function NewMenu({ routines, triggers, onPick }: { routines: boolean; triggers: boolean; onPick: (editing: Editing) => void }): React.ReactElement {
  // Non-modal: a modal menu still closing as the editor mounts would leave the page unclickable.
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className="h-9 shrink-0 gap-1.5 rounded-lg px-3.5" data-triggers-new="">
          <Plus className="h-3.5 w-3.5" />{t('triggersView.new.button')}<ChevronDown className="h-3.5 w-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        {routines ? (
          <DropdownMenuItem onSelect={() => onPick({ kind: 'routine', routine: null })} data-triggers-new-kind="routine" className="items-start gap-2.5 py-2">
            <Clock className="mt-0.5 h-4 w-4 shrink-0" />
            <span><span className="block">{t('triggersView.new.routine')}</span><span className="block text-[12px] opacity-70">{t('triggersView.new.routineHint')}</span></span>
          </DropdownMenuItem>
        ) : null}
        {triggers ? (
          <>
            <DropdownMenuItem onSelect={() => onPick({ kind: 'trigger', source: 'schedule', trigger: null })} data-triggers-new-kind="schedule" className="items-start gap-2.5 py-2">
              <Clock className="mt-0.5 h-4 w-4 shrink-0" />
              <span><span className="block">{t('triggersView.new.schedule')}</span><span className="block text-[12px] opacity-70">{t('triggersView.new.scheduleHint')}</span></span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onPick({ kind: 'trigger', source: 'webhook', trigger: null })} data-triggers-new-kind="webhook" className="items-start gap-2.5 py-2">
              <Webhook className="mt-0.5 h-4 w-4 shrink-0" />
              <span><span className="block">{t('triggersView.new.webhook')}</span><span className="block text-[12px] opacity-70">{t('triggersView.new.webhookHint')}</span></span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onPick({ kind: 'trigger', source: 'event', trigger: null })} data-triggers-new-kind="event" className="items-start gap-2.5 py-2">
              <Zap className="mt-0.5 h-4 w-4 shrink-0" />
              <span><span className="block">{t('triggersView.new.event')}</span><span className="block text-[12px] opacity-70">{t('triggersView.new.eventHint')}</span></span>
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Triggers page (TODO #216, redrawn): every automation in one list — the
 * routines and the triggers, whatever starts them — read as a sentence, with
 * a sheet that says When / If / Then and holds every action. A second view
 * lays the schedules out over the coming week. Filter, view and sheet live in
 * the address (`?filter=`, `?view=agenda`, `?id=`); the former `?tab=` still
 * lands on its source.
 */
export function TriggersPage(): React.ReactElement | null {
  const caps = useCapabilities();
  const modules = { routines: isModuleOn(caps, ROUTINES_MODULE), triggers: isModuleOn(caps, TRIGGERS_MODULE) };
  const workflowsOn = isModuleOn(caps, WORKFLOWS_MODULE);
  const { state, reload } = useAutomations(modules);
  const labelOf = useAgentLabels();
  const agents = useAgentNames();
  const workflows = useWorkflowChoices(workflowsOn && modules.triggers);
  const now = useNow();
  const [start] = useState(initial);
  const [filter, setFilterState] = useState<ViewFilter>(start.filter);
  const [view, setViewState] = useState<View>(start.view);
  const [selectedId, setSelectedState] = useState<string | null>(start.id);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [testing, setTesting] = useState<TriggerPublic | null>(null);
  const [journal, setJournal] = useState<TriggerPublic | null>(null);
  // Creation may hand out two secrets (received / sent): shown one after the other.
  const [queue, setQueue] = useState<Shown[]>([]);
  const shown = queue[0] ?? null;

  const setFilter = (next: ViewFilter) => { setFilterState(next); writeSearch({ filter: filterToSearch(next) }); };
  const setView = (next: View) => { setViewState(next); writeSearch({ view: next === 'agenda' ? 'agenda' : null }); };
  const select = (id: string | null) => { setSelectedState(id); writeSearch({ id }); };

  const items = state.kind === 'ready' ? state.items : [];
  const visible = useMemo(
    () => items.filter((item) => matchesFilter(item, filter) && matchesQuery(item, query)),
    [items, filter, query],
  );
  const groups = useMemo(() => groupAutomations(visible, (a, b) => compareText(a, b)), [visible]);
  const selected = items.find((item) => item.id === selectedId) ?? null;

  if (!modules.routines && !modules.triggers) return null;

  async function toggle(item: Automation) {
    const res = item.routine
      ? await requestJson('PUT', `/api/ui/routines/${encodeURIComponent(item.id)}`, { enabled: !item.enabled })
      : await requestJson('PATCH', triggerApi(item.id), { enabled: !item.enabled });
    if (res.ok) void reload(); else toast.error(res.error);
  }

  async function remove(item: Automation) {
    if (!(await confirmAction({ title: t('triggersPage.deleteConfirm', { name: item.name }), confirmLabel: t('confirmDialog.delete'), destructive: true }))) return;
    const res = item.routine
      ? await requestJson('DELETE', `/api/ui/routines/${encodeURIComponent(item.id)}`)
      : await requestJson('DELETE', triggerApi(item.id));
    if (!res.ok) { toast.error(res.error); return; }
    toast.success(t('triggersPage.deleted'));
    select(null);
    void reload();
  }

  async function rotate(item: Automation) {
    const scheme = authOf(item.trigger);
    if (!item.trigger || !scheme || !(await confirmAction({ title: t('triggersPage.rotateConfirm', { name: item.name }), confirmLabel: t('confirmDialog.renew'), destructive: true }))) return;
    const res = await requestJson<SavedTrigger>('POST', triggerApi(item.id, 'secret'));
    if (!res.ok || !res.data.secret) { toast.error(res.ok ? t('triggersPage.rotateFailed') : res.error); return; }
    setQueue([{ secret: res.data.secret, scheme, url: hookUrl(item.trigger, window.location.origin) }]);
  }

  async function rotateOutbound(item: Automation) {
    if (!(await confirmAction({ title: t('triggersPage.rotateOutboundConfirm', { name: item.name }), confirmLabel: t('confirmDialog.renew'), destructive: true }))) return;
    const res = await requestJson<SavedTrigger>('POST', triggerApi(item.id, 'outbound-secret'));
    if (!res.ok || !res.data.outbound_secret) { toast.error(res.ok ? t('triggersPage.rotateFailed') : res.error); return; }
    setQueue([{ secret: res.data.outbound_secret, scheme: 'standard', url: null, outbound: true }]);
  }

  // A person vouches for the files as they are now: the daemon refuses any caller but a session.
  async function reapprove(item: Automation) {
    if (!(await confirmAction({ title: t('triggersPage.scriptApproval.confirm', { name: item.name }), confirmLabel: t('triggersPage.scriptApproval.reapprove') }))) return;
    const res = await requestJson('POST', triggerApi(item.id, 'approve-script'));
    if (res.ok) { toast.success(t('triggersPage.scriptApproval.done')); void reload(); } else toast.error(res.error);
  }

  async function convert(item: Automation) {
    if (!(await confirmAction({ title: t('workflows.convertConfirm'), confirmLabel: t('confirmDialog.convert') }))) return;
    const response = await fetch(`/api/ui/workflows/import/routine/${encodeURIComponent(item.id)}`, { method: 'POST' });
    const value = await response.json().catch(() => null) as { workflow?: { slug: string } } | null;
    if (!response.ok || !value?.workflow) { toast.error(apiErrorMessage(value, t('routinesPage.conversionFailed'))); return; }
    toast.success(t('routinesPage.workflowCreated'));
    location.assign(`/workflows/${value.workflow.slug}`);
  }

  function saved({ trigger, secret, outbound_secret: outboundSecret }: SavedTrigger) {
    setEditing(null);
    toast.success(t('triggersPage.saved'));
    const scheme = authOf(trigger);
    const next: Shown[] = [];
    if (secret && scheme) next.push({ secret, scheme, url: hookUrl(trigger, window.location.origin) });
    if (outboundSecret) next.push({ secret: outboundSecret, scheme: 'standard', url: null, outbound: true });
    if (next.length) setQueue(next);
    select(trigger.id);
    void reload();
  }

  const handlers: SheetHandlers = {
    onBack: () => select(null),
    onEdit: (item) => setEditing(item.routine ? { kind: 'routine', routine: item.routine } : { kind: 'trigger', source: item.source, trigger: item.trigger }),
    onToggle: (item) => { void toggle(item); },
    onDelete: (item) => { void remove(item); },
    onTest: (item) => setTesting(item.trigger),
    onJournal: (item) => setJournal(item.trigger),
    onRotate: (item) => { void rotate(item); },
    onRotateOutbound: (item) => { void rotateOutbound(item); },
    onReapprove: (item) => { void reapprove(item); },
    onConvert: workflowsOn ? (item) => { void convert(item) } : null,
    onCopyUrl: (url) => { void copyWithToast(url, 'triggersPage.urlCopied'); },
  };

  const hideWhenOpen = selected ? 'hidden lg:block' : '';
  const body = (() => {
    if (state.kind === 'loading') return <p className="px-6 py-4 text-[13px] text-muted-foreground">{t('triggersPage.loading')}</p>;
    if (state.kind === 'forbidden') return <p role="alert" className="px-6 py-4 text-[13px] text-muted-foreground">{t('triggersPage.forbidden')}</p>;
    if (state.kind === 'failed') return <p role="alert" className="px-6 py-4 text-[13px] text-destructive">{t('triggersPage.loadFailed', { error: state.error })}</p>;
    if (items.length === 0) return <p className="px-6 py-6 text-[13.5px] text-muted-foreground">{t('triggersView.empty')}</p>;
    if (visible.length === 0) return <p className="px-6 py-4 text-[13px] text-muted-foreground">{t('triggersView.noMatch')}</p>;
    return <AutomationRows groups={groups} selected={selectedId} onOpen={(item) => select(item.id)} agentLabel={labelOf} now={now} />;
  })();

  return (
    <div className="relative z-[1] flex h-full min-h-0 flex-col overflow-auto px-4 pb-6 pt-5 sm:px-6" data-triggers-page="">
      {editing?.kind === 'routine' ? (
        <RoutineDialog
          agents={agents.rows}
          routine={editing.routine}
          onSaved={(id) => { if (id) select(id); void reload(); }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {editing?.kind === 'trigger' ? (
        <TriggerEditor
          source={editing.source} trigger={editing.trigger} agents={agents.names} agentRoles={agents.roles} workflows={workflows}
          onClose={() => setEditing(null)} onSaved={saved}
        />
      ) : null}
      {testing ? <TestDialog trigger={testing} onClose={() => { setTesting(null); void reload(); }} /> : null}
      {journal ? <JournalDialog trigger={journal} onClose={() => setJournal(null)} /> : null}
      {shown ? <SecretDialog key={shown.secret} secret={shown.secret} scheme={shown.scheme} url={shown.url} outbound={shown.outbound} onClose={() => setQueue((q) => q.slice(1))} /> : null}

      <div className={cn('flex-wrap items-end gap-3', selected ? 'hidden lg:flex' : 'flex')}>
        <div className="min-w-0 flex-[1_1_20rem]">
          <h1 className="m-0 text-[22px] font-semibold -tracking-[0.01em]">{t('triggersPage.title')}</h1>
          <p className="m-0 mt-1 text-[13px] text-muted-foreground">{t('triggersView.subtitle')}</p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="flex rounded-lg bg-muted p-0.5" role="group" aria-label={t('triggersView.views.label')}>
            {(['list', 'agenda'] as const).map((v) => {
              const Icon = v === 'list' ? List : CalendarClock;
              return (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                  data-triggers-view={v}
                  className={cn('inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[12.5px]', view === v ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                >
                  <Icon className="h-3.5 w-3.5" />{t(`triggersView.views.${v}`)}
                </button>
              );
            })}
          </div>
          <span className="flex-1 sm:hidden" />
          <NewMenu routines={modules.routines} triggers={modules.triggers} onPick={setEditing} />
        </div>
      </div>

      <div className={cn(
        'mt-4 grid min-h-0 flex-1 content-start gap-3',
        view === 'list' ? 'lg:grid-cols-[13rem_minmax(0,1fr)_minmax(22rem,26rem)]' : selected ? 'lg:grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)]' : '',
      )}>
        {view === 'list' ? (
          <div className="hidden min-w-0 lg:block">
            <FilterNav items={items} filter={filter} onFilter={setFilter} />
          </div>
        ) : null}

        <div className={cn('min-h-0 min-w-0', hideWhenOpen)}>
          {view === 'list' ? (
            <div className="min-h-0 rounded-2xl bg-card">
              <div className="flex items-center gap-2.5 px-4 pb-2 pt-4">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('triggersView.search')}
                    aria-label={t('triggersView.search')}
                    className="h-9 w-full rounded-lg bg-field pl-8 pr-3 text-[13px] outline-none [@media_(pointer:coarse)]:text-[16px] placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                  />
                </div>
              </div>
              <div className="px-4 pb-1 lg:hidden"><FilterSelect items={items} filter={filter} onFilter={setFilter} /></div>
              {body}
            </div>
          ) : state.kind === 'ready' ? (
            <AgendaView items={items} onOpen={(item) => select(item.id)} agentLabel={labelOf} selected={selectedId} now={now} />
          ) : body}
        </div>

        <aside
          // The agenda takes the whole width until a line is opened.
          className={cn('min-h-0 min-w-0 rounded-2xl bg-card px-5 py-5 lg:sticky lg:top-0 lg:self-start', selected ? '' : view === 'list' ? 'hidden lg:block' : 'hidden')}
          aria-label={selected?.name ?? t('triggersView.sheet.empty')}
          data-triggers-sheet=""
        >
          {selected ? (
            <AutomationSheet item={selected} handlers={handlers} agentLabel={labelOf} now={now} />
          ) : (
            <p className="m-0 text-[13px] text-muted-foreground">{t(state.kind === 'ready' && items.length ? 'triggersView.sheet.empty' : 'triggersView.sheet.start')}</p>
          )}
        </aside>
      </div>
    </div>
  );
}
