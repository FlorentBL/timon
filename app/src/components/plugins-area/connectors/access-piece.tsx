'use client';

/**
 * "Who can use it?", one piece for the three places that ask it. `ConnectorAccess`
 * is the host of `connectors.access`: it reads the projects, draws the faces and
 * paints the slot's occupant, the product's while no plugin took it. What is
 * chosen belongs to whoever mounts it, which also decides when it is written.
 */
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { Check, Search, Users } from 'lucide-react';
import { agentLabel } from '@/lib/agent-display-name-rule';
import { t } from '@/lib/i18n';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { CONNECTORS_ACCESS_SLOT } from '@/lib/plugin-host/slots';
import { cn } from '@/lib/utils';
import {
  ConnectorAccessProvider, useConnectorAccess,
  type ConnectorAccessAgent, type ConnectorAccessGroup, type ConnectorAccessValue,
} from './access-context';
import { AgentFace } from './agent-picker';
import { assignable, type AgentRef } from './model';

async function projectNames(): Promise<Record<string, string>> {
  const response = await fetch('/api/ui/projects', { cache: 'no-store' });
  if (!response.ok) return {};
  const body = (await response.json().catch(() => ({}))) as { projects?: { slug?: unknown; name?: unknown }[] };
  const names: Record<string, string> = {};
  for (const project of body.projects ?? []) {
    if (typeof project.slug === 'string') names[project.slug] = typeof project.name === 'string' && project.name ? project.name : project.slug;
  }
  return names;
}

export function ConnectorAccess({ agents, failed = false, mode, offersAll, onMode, checked, onCheck, listsInAll = false, disabled = false }: {
  /** `null` while they are read. */
  agents: readonly AgentRef[] | null;
  failed?: boolean;
  mode: ConnectorAccessValue['mode'];
  offersAll: boolean;
  onMode: (mode: ConnectorAccessValue['mode']) => void;
  checked: (agent: AgentRef) => boolean;
  onCheck: (names: string[], checked: boolean) => void;
  /** Under "All of Timon", list the agents too, so one can be taken out. */
  listsInAll?: boolean;
  disabled?: boolean;
}): ReactElement {
  const claimed = useSlotEntries(CONNECTORS_ACCESS_SLOT).length > 0;
  const [projects, setProjects] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    void projectNames().then((names) => { if (alive) setProjects(names); }, () => undefined);
    return () => { alive = false; };
  }, []);

  const listed = useMemo(() => assignable(agents ?? []), [agents]);
  // Drawn once per read: a tick must not redraw a hundred pictures.
  const faces = useMemo(() => new Map(listed.map((agent) => [agent.name, <AgentFace key={agent.name} agent={agent} />])), [listed]);

  const byProject = new Map<string, ConnectorAccessAgent[]>();
  for (const agent of listed) {
    const id = agent.project ?? '';
    const entry = { name: agent.name, label: agentLabel(agent), face: faces.get(agent.name), checked: checked(agent) };
    byProject.set(id, [...(byProject.get(id) ?? []), entry]);
  }
  const groups: ConnectorAccessGroup[] = [...byProject]
    .map(([id, members]) => ({ id, label: id ? (projects[id] ?? id) : t('connectorsSpace.access.noProject'), agents: members }))
    .sort((a, b) => Number(a.id !== '') - Number(b.id !== '') || a.label.localeCompare(b.label));

  const value: ConnectorAccessValue = {
    mode,
    offersAll,
    setMode: (next) => { if (!disabled && next !== mode && (next === 'some' || offersAll)) onMode(next); },
    listed: mode === 'some' || listsInAll,
    groups,
    loading: agents === null && !failed,
    failed,
    disabled,
    check: (names, on) => { if (!disabled) onCheck(names, on); },
  };

  return (
    <ConnectorAccessProvider value={value}>
      {claimed ? <SlotSingle name={CONNECTORS_ACCESS_SLOT} /> : <ProductConnectorAccess />}
    </ConnectorAccessProvider>
  );
}

const MODES = ['all', 'some'] as const;

/** The product's piece: the default occupant of `connectors.access`. */
export function ProductConnectorAccess(): ReactElement | null {
  const access = useConnectorAccess();
  const radios = useRef<HTMLDivElement>(null);
  if (!access) return null;
  const { mode, offersAll, groups, disabled } = access;
  const modes = offersAll || mode === 'all' ? MODES : (['some'] as const);
  const everyone = groups.flatMap((group) => group.agents);
  const chosen = everyone.filter((agent) => agent.checked);

  const onRadioKey = (event: KeyboardEvent): void => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || modes.length < 2) return;
    event.preventDefault();
    const next = mode === 'all' ? 'some' : 'all';
    access.setMode(next);
    radios.current?.querySelector<HTMLElement>(`[data-access-mode="${next}"]`)?.focus();
  };

  return (
    <section className="flex min-w-0 flex-col" data-connector-access>
      <h2 id="connector-access-title" className="m-0 mb-2.5 text-[14px] font-semibold">{t('connectorsSpace.access.title')}</h2>
      <div
        ref={radios}
        role="radiogroup"
        aria-labelledby="connector-access-title"
        onKeyDown={onRadioKey}
        className={cn('grid gap-2.5', modes.length > 1 && 'min-[561px]:grid-cols-2')}
      >
        {modes.map((each) => {
          const on = mode === each;
          const faces = (each === 'all' ? everyone : chosen).slice(0, 4);
          const hint = each === 'all'
            ? t('connectorsSpace.access.allHint')
            : chosen.length > 0 && mode === 'some'
              ? t('connectorsSpace.access.chosen', { count: chosen.length })
              : t('connectorsSpace.access.someHint');
          return (
            <button
              key={each}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              disabled={disabled}
              data-access-mode={each}
              onClick={() => access.setMode(each)}
              className={cn(
                'flex min-w-0 flex-col gap-3 rounded-[20px] p-4 text-left disabled:cursor-default',
                on ? 'bg-primary/10 ring-2 ring-inset ring-primary' : 'bg-muted enabled:hover:bg-muted/70',
              )}
            >
              <span className="flex h-[30px] items-center justify-between gap-2">
                <span aria-hidden className="flex min-w-0 -space-x-2">
                  {faces.length > 0
                    ? faces.map((agent) => <span key={agent.name} className="flex rounded-full ring-2 ring-popover">{agent.face}</span>)
                    : <span className="grid size-7 place-items-center rounded-full bg-popover text-muted-foreground"><Users className="size-3.5" /></span>}
                </span>
                <span aria-hidden className={cn('size-5 shrink-0 rounded-full ring-inset', on ? 'ring-[6px] ring-primary' : 'ring-2 ring-border')} />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] font-semibold">{t(`connectorsSpace.access.${each}`)}</span>
                <span className="block text-[13px] leading-snug text-muted-foreground">{hint}</span>
              </span>
            </button>
          );
        })}
      </div>
      {access.listed && <AgentList access={access} />}
    </section>
  );
}

function AgentList({ access }: { access: ConnectorAccessValue }): ReactElement {
  const { groups, loading, failed, disabled, mode } = access;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // Stable for the memoised lines, whatever the host hands this time.
  const latest = useRef(access.check);
  latest.current = access.check;
  const toggle = useRef((name: string, on: boolean) => latest.current([name], on)).current;

  const needle = query.trim().toLocaleLowerCase();
  const shown = needle
    ? groups.map((group) => ({
      ...group,
      agents: group.label.toLocaleLowerCase().includes(needle)
        ? group.agents
        : group.agents.filter((agent) => `${agent.label} ${agent.name}`.toLocaleLowerCase().includes(needle)),
    })).filter((group) => group.agents.length > 0)
    : groups;
  const lines = shown.flatMap((group) => group.agents);
  // One line takes Tab; the arrows move from it.
  const tabbable = lines.some((agent) => agent.name === active) ? active : lines[0]?.name ?? null;

  const move = (event: KeyboardEvent): void => {
    const rows = list.current ? Array.from(list.current.querySelectorAll<HTMLElement>('[data-access-agent]')) : [];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to = event.key === 'ArrowDown' ? at + 1
      : event.key === 'ArrowUp' ? at - 1
        : event.key === 'Home' ? 0
          : event.key === 'End' ? rows.length - 1
            : null;
    if (to === null || at < 0) return;
    event.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
  };

  return (
    <div className="mt-2.5 rounded-[20px] bg-muted p-2.5">
      {mode === 'all' && <p className="m-0 px-2.5 pb-2 pt-1 text-[12.5px] text-muted-foreground">{t('connectorsSpace.access.leaveOut')}</p>}
      {loading && <p className="m-0 p-3 text-[13px] text-muted-foreground">{t('common.loading')}</p>}
      {failed && <p role="alert" className="m-0 p-3 text-[13px] text-destructive">{t('connectorsSpace.agents.loadFailed')}</p>}
      {!loading && !failed && groups.length === 0 && <p className="m-0 p-3 text-[13px] text-muted-foreground">{t('connectorsSpace.agents.none')}</p>}
      {groups.length > 0 && (
        <>
          <span className="relative block">
            <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault();
                if (event.key !== 'ArrowDown') return;
                event.preventDefault();
                list.current?.querySelector<HTMLElement>('[data-access-agent]')?.focus();
              }}
              placeholder={t('connectorsSpace.access.search')}
              aria-label={t('connectorsSpace.access.search')}
              className="h-10 w-full min-w-0 rounded-xl border-0 bg-popover pl-10 pr-3 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-primary [@media_(pointer:coarse)]:text-[16px]"
            />
          </span>
          <div ref={list} onKeyDown={move} className="mt-2 max-h-[212px] overflow-y-auto [scrollbar-width:thin]">
            {shown.length === 0 && <p className="m-0 p-3 text-[13px] text-muted-foreground">{t('connectorsSpace.access.noMatch')}</p>}
            {shown.map((group) => {
              const all = group.agents.every((agent) => agent.checked);
              return (
                <div key={group.id} role="group" aria-label={group.label}>
                  <div className="flex items-center justify-between gap-3 px-2.5 pb-1 pt-2.5 text-[12.5px] text-muted-foreground">
                    <span className="min-w-0 truncate">{group.label}</span>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => access.check(group.agents.filter((agent) => agent.checked === all).map((agent) => agent.name), !all)}
                      aria-label={t(all ? 'connectorsSpace.access.removeProjectNamed' : 'connectorsSpace.access.wholeProjectNamed', { name: group.label })}
                      className="shrink-0 rounded-md px-1 font-medium text-primary disabled:opacity-50"
                    >
                      {t(all ? 'connectorsSpace.access.removeProject' : 'connectorsSpace.access.wholeProject')}
                    </button>
                  </div>
                  {group.agents.map((agent) => (
                    <AgentLine
                      key={agent.name}
                      name={agent.name}
                      label={agent.label}
                      face={agent.face}
                      checked={agent.checked}
                      disabled={disabled}
                      tabbable={agent.name === tabbable}
                      onToggle={toggle}
                      onFocus={setActive}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

const AgentLine = memo(function AgentLine({ name, label, face, checked, disabled, tabbable, onToggle, onFocus }: {
  name: string;
  label: string;
  face: ReactNode;
  checked: boolean;
  disabled: boolean;
  tabbable: boolean;
  onToggle: (name: string, on: boolean) => void;
  onFocus: (name: string) => void;
}): ReactElement {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      // Not `disabled`: a line must keep focus while its write is under way.
      aria-disabled={disabled || undefined}
      tabIndex={tabbable ? 0 : -1}
      data-access-agent={name}
      onClick={() => onToggle(name, !checked)}
      onFocus={() => onFocus(name)}
      className="flex w-full items-center gap-3 rounded-xl px-2.5 py-1.5 text-left hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] aria-disabled:cursor-default"
    >
      {face}
      <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{label}</span>
      <span aria-hidden className={cn('grid size-[22px] shrink-0 place-items-center rounded-[8px]', checked ? 'bg-primary text-primary-foreground' : 'text-transparent ring-2 ring-inset ring-border')}>
        <Check className="size-3.5" />
      </span>
    </button>
  );
});
