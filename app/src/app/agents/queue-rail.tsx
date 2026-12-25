'use client';

import { ChatLink } from '@/components/chat/chat-link';
import { Tile } from '@/components/tile';
import type { WidgetProps } from '@/components/widget-host/widget-props';
import { useChatRail } from '@/components/chat/chat-rails';
import { t } from '@/lib/i18n';
import { chatHref } from '@/lib/chat-island-params';
import { ALL_FILTER } from '@/lib/kanban-filters';
import { filterQueueByProject, queueMissionIds, readQueueRailProject, writeQueueRailProject } from '@/lib/queue-rail-filter';
import { sharedGet } from '@/lib/shared-read';
import { useEffect, useMemo, useState } from 'react';
import { sseOn } from '@/lib/sse-stream';
import { startSecondaryPoll } from '@/lib/secondary-poll';
import { missionActivity } from '@/lib/mission-activity';
import { machineScopedStorage } from '@/lib/machines/machine-storage';
import { ChevronDown } from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { useBackendCatalog } from '@/lib/backends';
import { taskRunView, type TaskRunBy, type TaskRunView } from '@/lib/task-runner';
import { useAgentLabels } from '@/lib/agent-label';

type Mission = {
  id: string;
  turn_active?: boolean;
  pending_action_at?: number | null;
};

type Task = {
  id: string;
  title: string;
  agent_name: string;
  status: string;
  mission_id?: string | null;
  scheduled_at?: number | null;
  type?: string | null;
  project?: string | null;
  run_by?: TaskRunBy | null;
  backend_override?: string | null;
  model_override?: string | null;
  effective_backend?: string | null;
  effective_model?: string | null;
};

type Projet = { slug: string; name?: string | null };

function firstLine(s: string | undefined | null, max = 64): string {
  if (!s) return '—';
  // Skips "TASK_ID: …" and empty lines, takes the first useful line of text.
  const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
  const meaningful = lines.find((l) => !/^TASK_ID:/i.test(l)) ?? lines[0] ?? '—';
  return meaningful.length > max ? meaningful.slice(0, max - 1) + '…' : meaningful;
}

function TaskModel({ run }: { run: TaskRunView }) {
  if (!run.model) return null;
  return (
    <span className="ml-auto inline-flex min-w-0 max-w-[45%] shrink items-center gap-1 text-[10.5px] text-muted-foreground" data-task-model={run.model}>
      {!run.mark.empty && (
        <BrandMark
          icon={run.mark.icon}
          brand={run.mark.brand}
          slug={run.mark.slug}
          fallbackIcon={run.mark.fallbackIcon}
          fallbackBrand={run.mark.fallbackBrand}
          className="size-3 flex-none"
        />
      )}
      <span className="truncate">{run.model}</span>
    </span>
  );
}

export function QueueRail({ handle, className }: WidgetProps) {
  const [missions, setMissions] = useState<Mission[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [agentProjects, setAgentProjects] = useState<ReadonlyMap<string, string | null>>(new Map());
  const [projects, setProjects] = useState<Projet[]>([]);
  const [choice, setChoice] = useState<string>(ALL_FILTER);
  const catalog = useBackendCatalog();
  const labelOf = useAgentLabels();

  // In a chat, the conversation's project decides; elsewhere (the Agents page,
  // the cockpit) no single project is in context, so the rail lists them all
  // unless the user picks one. Same split as the Project TO DO widget.
  const chatSlug = useChatRail()?.slug ?? null;
  const slug = chatSlug ?? choice;

  // Read after mount: `localStorage` does not exist during server rendering.
  useEffect(() => { setChoice(readQueueRailProject(machineScopedStorage(window.localStorage))); }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [ar, pr] = await Promise.all([
          sharedGet('/api/ui/agents'),
          chatSlug ? Promise.resolve(null) : sharedGet('/api/ui/projects'),
        ]);
        if (ar.ok) {
          const aj = (await ar.json()) as { agents?: { name: string; project?: string | null }[] };
          if (alive) setAgentProjects(new Map((aj.agents ?? []).map((a) => [a.name, a.project ?? null])));
        }
        if (pr?.ok) {
          const pj = (await pr.json()) as { projects?: Projet[] };
          if (alive) setProjects(pj.projects ?? []);
        }
      } catch { /* no mapping: only the unfiltered view works */ }
    })();
    return () => { alive = false; };
  }, [chatSlug]);

  useEffect(() => {
    async function refresh(signal: AbortSignal) {
      try {
        // One snapshot of the waiting and running tasks avoids counting a
        // task twice during dispatch. A daemon that does not know the view
        // answers its whole list, which the project filter below narrows:
        // `done_limit=1` keeps its closed tasks to one, as the rail's earlier
        // read did. A daemon that knows the view ignores it.
        const tr = await fetch('/api/ui/tasks?view=queue&done_limit=1', { cache: 'no-store', signal });
        if (!tr.ok) {
          console.error('Task queue refresh failed', tr.status);
          return;
        }
        const tj = (await tr.json()) as { tasks: Task[] };
        if (signal.aborted) return;
        setTasks(tj.tasks ?? []);
        // Missions enrich linked task rows only and never decide membership:
        // only those of the in-progress tasks are read. A daemon that does
        // not know `ids` answers with its latest missions, read as before.
        const wanted = queueMissionIds(tj.tasks ?? []);
        if (wanted.length === 0) {
          setMissions([]);
          return;
        }
        const mr = await fetch(`/api/ui/missions?${new URLSearchParams({ ids: wanted.join(',') })}`, { cache: 'no-store', signal });
        if (!mr.ok) {
          console.error('Task queue activity refresh failed', mr.status);
          return;
        }
        const mj = (await mr.json()) as { missions: Mission[] };
        if (!signal.aborted) setMissions(mj.missions ?? []);
      } catch {
        if (!signal.aborted) console.error('Task queue refresh failed');
      }
    }
    // One read at a time, none while the page is hidden or behind Settings;
    // a finished turn or mission reads at once under the same rules.
    const poll = startSecondaryPoll(refresh, 5000);
    const h = () => poll.now();
    const unsubs = [sseOn('mission_complete', h), sseOn('turn_complete', h)];
    return () => {
      poll();
      unsubs.forEach((u) => u());
    };
  }, []);

  const filtered = useMemo(() => filterQueueByProject(tasks, slug, agentProjects),
    [tasks, slug, agentProjects]);
  const missionById = useMemo(() => new Map(missions.map((m) => [m.id, m])), [missions]);
  // Cap cards after filtering, but keep the counts equivalent to the board.
  const runningShown = filtered.running.slice(0, 12);
  const queuedShown = filtered.queued.slice(0, 20);
  const empty = filtered.running.length === 0 && filtered.queued.length === 0;

  // The browser's own arrow is hidden and drawn with the same chevron as the
  // Kanban and Missions filters: the native one looked like an unstyled form
  // field beside them, light mode especially.
  const picker = chatSlug ? null : (
    <div className="pointer-events-auto relative">
      <select
        value={choice}
        aria-label={t('agentsLayout.projectFilter')}
        onChange={(e) => { setChoice(e.target.value); writeQueueRailProject(machineScopedStorage(window.localStorage), e.target.value); }}
        className="h-8 w-full cursor-pointer appearance-none rounded-lg border border-transparent bg-field-ink/[0.06] pl-2.5 pr-8 text-[12px] text-foreground outline-none transition-colors focus:border-primary/60 [@media_(pointer:coarse)]:text-[16px]"
      >
        <option value={ALL_FILTER}>{t('agentsLayout.allProjects')}</option>
        {projects.map((p) => <option key={p.slug} value={p.slug}>{p.name || p.slug}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
    </div>
  );

  // The rail keeps its place when the queue is empty instead of unmounting:
  // a column that vanishes looks like a regression when there is simply
  // nothing left to do, and the layout no longer jumps when the last task
  // moves to DONE.
  return (
    <Tile title={t('agentsLayout.tasks')} subtitle={filtered.running.length + filtered.queued.length || undefined} actions={handle} className={className} bodyClassName="p-3">
      <div className="flex flex-col gap-3 overflow-y-auto pr-1 scrollbar-none flex-1 pointer-events-auto">
      {picker}
      {runningShown.length > 0 && (
        <section className="flex flex-col gap-2 pointer-events-auto">
          <h3 className="px-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            <span className="mr-1.5 inline-block size-1.5 animate-pulse rounded-full bg-[hsl(var(--warning))] align-middle shadow-[0_0_6px_hsl(var(--warning))]" />
            {t('agentsLayout.runningCount', { count: filtered.running.length })}
          </h3>
          {runningShown.map((task) => {
            const run = taskRunView(catalog, task);
            const mission = task.mission_id ? missionById.get(task.mission_id) : undefined;
            const activity = missionActivity(mission ?? {});
            return (
            <ChatLink
              key={task.id}
              data-task-id={task.id}
              href={chatHref(run.agent, task.mission_id ?? undefined)}
              className="qr-card group relative block rounded-xl border border-border/60 bg-panel-card/70 px-3 py-2.5 shadow-lg backdrop-blur transition-all hover:border-primary/60 hover:bg-card/90"
            >
              <div className="flex min-w-0 items-center gap-2" title={run.title} data-task-runner={run.agent}>
                {activity === 'thinking' ? (
                  <span className="qr-thinking shrink-0" aria-label={t('agentsLayout.activityThinking')}>
                    <span className="qr-dot" />
                    <span className="qr-dot" />
                    <span className="qr-dot" />
                  </span>
                ) : activity === 'needs_action' ? (
                  <span className="qr-needs-action shrink-0" aria-label={t('agentsLayout.activityNeedsAction')}>⚠</span>
                ) : (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
                    aria-label={t('agentsLayout.activityIdle')}
                  />
                )}
                <span className="min-w-0 truncate text-[11px] font-medium text-foreground">
                  {labelOf(run.agent)}
                </span>
                {task.type && (
                  <span className="shrink-0 rounded border border-border/60 bg-muted/30 px-1 text-[9px] uppercase tracking-wider text-muted-foreground">
                    {task.type}
                  </span>
                )}
                <TaskModel run={run} />
              </div>
              <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-snug text-muted-foreground group-hover:text-foreground/85">
                {firstLine(task.title, 140)}
              </p>
              {activity === 'needs_action' && (
                <div className="qr-validation-badge mt-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold">
                  <span>⚠</span>
                  <span>{t('agentsLayout.validationRequired')}</span>
                </div>
              )}
            </ChatLink>
            );
          })}
        </section>
      )}

      {queuedShown.length > 0 && (
        <section className="flex flex-col gap-2 pointer-events-auto">
          <h3 className="px-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            <span className="mr-1.5 inline-block size-1.5 rounded-full bg-muted-foreground/40 align-middle" />
            {t('agentsLayout.queuedCount', { count: filtered.queued.length })}
          </h3>
          {queuedShown.map((task) => {
            const run = taskRunView(catalog, task);
            return (
            <ChatLink
              key={task.id}
              data-task-id={task.id}
              href={chatHref(run.agent)}
              className="qr-card group relative block rounded-xl border border-border/50 bg-panel-card/55 px-3 py-2.5 shadow-md backdrop-blur transition-all hover:border-primary/50 hover:bg-card/85"
            >
              {/* Comic-style Z's floating away — 3 chars, offset in x/delay
                  so the sequence shows a continuous loop. */}
              <span className="qr-zzz" aria-hidden>
                <span className="qr-z">Z</span>
                <span className="qr-z">Z</span>
                <span className="qr-z">Z</span>
              </span>
              <div className="flex min-w-0 items-center gap-2" title={run.title} data-task-runner={run.agent}>
                <span className="min-w-0 truncate text-[11px] font-medium text-foreground/85">
                  {labelOf(run.agent)}
                </span>
                {task.type && (
                  <span className="shrink-0 rounded border border-border/60 bg-muted/30 px-1 text-[9px] uppercase tracking-wider text-muted-foreground">
                    {task.type}
                  </span>
                )}
                <TaskModel run={run} />
              </div>
              <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-snug text-muted-foreground group-hover:text-foreground/80">
                {firstLine(task.title, 140)}
              </p>
            </ChatLink>
            );
          })}
        </section>
      )}

      {empty && (
        <div className="pointer-events-auto rounded-xl bg-panel-card/40 px-3 py-4 text-center backdrop-blur">
          <p className="text-[12.5px] font-medium text-foreground/80">
            {t('agentsLayout.emptyTitle')}
          </p>
          <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">
            {t('agentsLayout.emptyBody')}
          </p>
        </div>
      )}

      </div>{/* end scrollable content */}
      <style>{`
        .qr-card { transform: translateZ(0); }
        .qr-thinking { display: inline-flex; align-items: center; gap: 3px; height: 10px; }
        .qr-thinking .qr-dot {
          width: 4px; height: 4px; border-radius: 50%;
          background: hsl(var(--warning));
          box-shadow: 0 0 6px hsl(var(--warning) / 0.6);
          animation: qr-bounce 1.05s ease-in-out infinite;
        }
        .qr-thinking .qr-dot:nth-child(2) { animation-delay: 0.15s; }
        .qr-thinking .qr-dot:nth-child(3) { animation-delay: 0.3s; }
        @keyframes qr-bounce {
          0%, 80%, 100% { transform: translateY(0); opacity: 0.55; }
          40% { transform: translateY(-4px); opacity: 1; }
        }

        .qr-needs-action {
          font-size: 10px;
          color: #f59e0b;
          text-shadow: 0 0 6px rgba(245,158,11,.7);
          animation: qr-na-blink 1.4s ease-in-out infinite;
        }
        @keyframes qr-na-blink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.3; }
        }
        .qr-validation-badge {
          background: rgba(245,158,11,0.12);
          border: 1px solid rgba(245,158,11,0.35);
          color: #f59e0b;
          text-shadow: 0 0 4px rgba(245,158,11,0.4);
          animation: qr-na-blink 1.4s ease-in-out infinite;
        }

        .qr-zzz {
          position: absolute;
          top: 6px; right: 10px;
          width: 28px; height: 28px;
          pointer-events: none;
        }
        .qr-zzz .qr-z {
          position: absolute;
          left: 50%;
          bottom: 0;
          font-weight: 700;
          color: hsl(var(--primary) / 0.75);
          text-shadow: 0 0 4px hsl(var(--primary) / 0.35);
          opacity: 0;
          transform: translate(-50%, 0) rotate(0deg) scale(0.85);
          animation: qr-zfly 2.4s ease-in-out infinite;
        }
        .qr-zzz .qr-z:nth-child(1) { font-size: 9px;  animation-delay: 0s;    }
        .qr-zzz .qr-z:nth-child(2) { font-size: 11px; animation-delay: 0.8s;  }
        .qr-zzz .qr-z:nth-child(3) { font-size: 13px; animation-delay: 1.6s;  }
        @keyframes qr-zfly {
          0%   { opacity: 0;   transform: translate(-50%, 6px)   rotate(-6deg) scale(0.75); }
          15%  { opacity: 0.95; }
          60%  { opacity: 0.6; transform: translate(-30%, -16px) rotate(10deg) scale(1);    }
          100% { opacity: 0;   transform: translate(-10%, -28px) rotate(22deg) scale(1.1);  }
        }
      `}</style>
    </Tile>
  );
}
