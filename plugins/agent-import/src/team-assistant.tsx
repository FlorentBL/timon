/**
 * Team packs, browser side: "Add a team" in the Agents page's bar, and the
 * team assistant (Where → Agents → Done), the import dialog fed with a pack.
 *
 * The assistant opens on an `ADD_TEAM_EVENT` (`contract.ts`): the browser
 * half only reaches its own routes, so the app, which opens it (first enable
 * of a pack, "Install in another project"), hands it `load` to fetch the
 * pack's document. The request is kept from the moment it is sent, so the app
 * may send it, then move to the Agents page, where the assistant paints.
 */
import React from 'react';
import type { ComponentType, ReactNode } from 'react';
import * as ui from '@timon/ui';
import type { ClientContext } from '@timon-ai/sdk';
import { ADD_TEAM_EVENT, type AddTeamRequest, type PackRolePreview, type StageResponse } from './contract.js';
import { applySummary, failureOf } from './assistant-state.js';
import {
  AgentCard, AgentImportProvider, CallFailure, Notice, WarningList, readJson, useImport,
} from './client.js';
import { roleLabel } from './role-label.js';
import {
  NO_WHERE, addTeamRequest, leftToDo, memoryBox, packRoles, packTarget, requestTeamPicker, unknownList, withMemories, type LeftToDo, type TeamWhere,
} from './team-state.js';
import messages from './messages.json';

const t = ui.createTranslator(messages);

type Api = ClientContext['api'];
type Navigate = (href: string) => void;

// The SDK leaves React out of its types; narrowed at this boundary.
type Children = { children?: ReactNode };
const Button = ui.Button as ComponentType<Children & {
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'default' | 'outline' | 'ghost';
  size?: 'sm' | 'default';
  className?: string;
}>;
const Input = ui.Input as ComponentType<{
  id?: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  maxLength?: number;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
}>;
const Label = ui.Label as ComponentType<Children & { htmlFor?: string; className?: string }>;
const Select = ui.Select as ComponentType<Children & { value: string; disabled?: boolean; onValueChange: (value: string) => void }>;
const SelectTrigger = ui.SelectTrigger as ComponentType<Children & { id?: string; 'aria-label'?: string }>;
const SelectValue = ui.SelectValue as ComponentType<Record<string, never>>;
const SelectContent = ui.SelectContent as ComponentType<Children>;
const SelectItem = ui.SelectItem as ComponentType<Children & { value: string }>;
const Dialog = ui.Dialog as ComponentType<Children & { open: boolean; onOpenChange: (open: boolean) => void }>;
const DialogContent = ui.DialogContent as ComponentType<Children & { style?: React.CSSProperties }>;
const DialogHeader = ui.DialogHeader as ComponentType<Children>;
const DialogTitle = ui.DialogTitle as ComponentType<Children>;
const DialogDescription = ui.DialogDescription as ComponentType<Children>;
const DropdownMenu = ui.DropdownMenu as ComponentType<Children>;
const MenuActionItem = ui.MenuActionItem as ComponentType<Children & { icon?: ReactNode; onClick?: () => void }>;
const DropdownMenuTrigger = ui.DropdownMenuTrigger as ComponentType<Children & { asChild?: boolean }>;
const DropdownMenuContent = ui.DropdownMenuContent as ComponentType<Children & { align?: 'start' | 'center' | 'end'; side?: 'top' | 'bottom' }>;
const DropdownMenuItem = ui.DropdownMenuItem as ComponentType<Children & { onSelect?: () => void; className?: string }>;

/* The request waiting for the assistant: one at a time, the last one wins; `seq` restarts it when sent again. */
let pending: { request: AddTeamRequest; seq: number } | null = null;
let sequence = 0;
const watchers = new Set<() => void>();
function setPending(next: AddTeamRequest | null): void {
  pending = next ? { request: next, seq: ++sequence } : null;
  for (const watcher of watchers) watcher();
}
function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

/** Listens for `ADD_TEAM_EVENT` for the plugin's lifetime (`ctx.effect`). */
export function listenForTeams(): () => void {
  const onRequest = (event: Event) => {
    const request = addTeamRequest((event as CustomEvent<unknown>).detail);
    if (request) setPending(request);
  };
  window.addEventListener(ADD_TEAM_EVENT, onRequest);
  return () => {
    window.removeEventListener(ADD_TEAM_EVENT, onRequest);
    setPending(null);
  };
}

const ICON = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

function TeamIcon({ className }: { className?: string }) {
  return (
    <svg {...ICON} className={className}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

/** `POST pack/stage` with the document `load` serves; `already_installed` is told apart. */
async function stagePack(api: Api, request: AddTeamRequest, installation: AddTeamRequest['installation'], onAlready: () => void): Promise<StageResponse> {
  let document: string;
  try {
    document = (await request.load()).document;
  } catch {
    throw new CallFailure({ key: 'team.errors.unavailable' });
  }
  let response: Response;
  try {
    response = await api('pack/stage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ plugin: request.plugin, document, ...(installation !== undefined ? { installation } : {}) }),
    });
  } catch {
    throw new CallFailure({ key: 'errors.network' });
  }
  const json = await readJson(response);
  if (!response.ok) {
    if ((json as { code?: unknown } | null)?.code === 'already_installed') onAlready();
    throw new CallFailure(failureOf('preview', response.status, json));
  }
  return json as StageResponse;
}

type Tab = 'where' | 'agents' | 'done';
const TABS: readonly Tab[] = ['where', 'agents', 'done'];

/** The three steps, in the look of the agent editor's tab strip; they follow the assistant, they are not clicked. */
function Steps({ current }: { current: Tab }) {
  const at = TABS.indexOf(current);
  return (
    <ol aria-label={t('team.steps')} className="inline-flex max-w-full items-center gap-1 self-start overflow-x-auto rounded-lg bg-muted p-1">
      {TABS.map((tab, index) => (
        <li
          key={tab}
          aria-current={tab === current ? 'step' : undefined}
          className={ui.cn(
            'flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-all',
            tab === current ? 'bg-background text-foreground shadow' : 'text-muted-foreground',
          )}
        >
          <span className={ui.cn('grid size-4 place-items-center rounded-full text-xs', index < at ? 'bg-primary/15 text-primary' : 'bg-muted-foreground/15')}>
            {index < at ? (
              <svg {...ICON} className="size-2.5"><path d="M20 6 9 17l-5-5" /></svg>
            ) : index + 1}
          </span>
          {t(`team.step.${tab}`)}
        </li>
      ))}
    </ol>
  );
}

function Choice({ kind, where, title, hint, icon, onPick, children }: {
  kind: TeamWhere['kind'];
  where: TeamWhere;
  title: string;
  hint: string;
  icon: ReactNode;
  onPick: () => void;
  children?: ReactNode;
}) {
  const picked = where.kind === kind;
  const id = React.useId();
  return (
    <li className={ui.cn('flex flex-col gap-3 rounded-lg p-3 transition-colors', picked ? 'bg-primary/10' : 'bg-muted/40 hover:bg-muted/60')}>
      <label htmlFor={id} className="flex cursor-pointer items-start gap-3">
        <input id={id} type="radio" name="team-where" checked={picked} onChange={onPick} className="mt-1 accent-primary" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-sm font-medium">{icon}{title}</span>
          <span className="text-xs text-muted-foreground">{hint}</span>
        </span>
      </label>
      {picked && children && <div className="flex flex-col gap-3 pl-7">{children}</div>}
    </li>
  );
}

/**
 * The project roles the pack names: a box on a new project (ticked, as the
 * daemon decides for a project without roles), a line elsewhere, where the
 * assistant sets none.
 */
function RolesBox({ where, roles, disabled, onToggle }: {
  where: TeamWhere;
  roles: readonly PackRolePreview[];
  disabled: boolean;
  onToggle: (on: boolean) => void;
}) {
  const id = React.useId();
  const list = roles.map((r) => t('team.roles.held', { role: roleLabel(r.role), agent: r.agent })).join(' · ');
  if (where.kind !== 'new-project') return <p className="text-xs text-muted-foreground">{t('team.roles.notHere', { roles: list })}</p>;
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded-lg bg-muted/40 p-3">
      <input id={id} type="checkbox" className="mt-0.5 accent-primary" checked={where.roles} disabled={disabled} onChange={(event) => onToggle(event.target.checked)} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">{t('team.roles.set')}</span>
        <span className="text-xs text-muted-foreground">{list}</span>
      </span>
    </label>
  );
}

function WhereStep({ where, onChange, onCancel, onNext }: {
  where: TeamWhere;
  onChange: (where: TeamWhere) => void;
  onCancel: () => void;
  onNext: () => void;
}) {
  const { value, controls } = useImport();
  const projects = value.preview?.projects ?? [];
  const roles = value.preview?.roles ?? [];
  const id = React.useId();
  const set = (patch: Partial<TeamWhere>) => onChange({ ...where, ...patch });
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-2">
        <Choice
          kind="project"
          where={where}
          title={t('team.where.project')}
          hint={t('team.where.projectHint')}
          icon={<svg {...ICON} className="size-3.5"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></svg>}
          onPick={() => set({ kind: 'project', project: where.project || projects[0]?.slug || '' })}
        >
          {projects.length > 0 ? (
            <Select value={where.project} disabled={value.busy} onValueChange={(project) => set({ project })}>
              <SelectTrigger aria-label={t('team.where.project')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {projects.map((p) => <SelectItem key={p.slug} value={p.slug}>{p.name ?? p.slug}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-xs text-muted-foreground">{t('team.where.projectNone')}</p>
          )}
        </Choice>
        <Choice
          kind="new-project"
          where={where}
          title={t('team.where.newProject')}
          hint={t('team.where.newProjectHint')}
          icon={<svg {...ICON} className="size-3.5"><path d="M12 10v6M9 13h6" /><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></svg>}
          onPick={() => set({ kind: 'new-project' })}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-name`} className="text-xs">{t('team.where.name')}</Label>
              <Input id={`${id}-name`} value={where.name} maxLength={100} disabled={value.busy} onChange={(e) => set({ name: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-cwd`} className="text-xs">{t('team.where.cwd')}</Label>
              <Input
                id={`${id}-cwd`}
                value={where.cwd}
                maxLength={4096}
                placeholder={t('team.where.cwdPlaceholder')}
                disabled={value.busy}
                onChange={(e) => set({ cwd: e.target.value })}
              />
            </div>
          </div>
        </Choice>
        <Choice
          kind="workspace"
          where={where}
          title={t('team.where.workspace')}
          hint={t('team.where.workspaceHint')}
          icon={<svg {...ICON} className="size-3.5"><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 17 10 5 10-5" /><path d="m2 12 10 5 10-5" /></svg>}
          onPick={() => set({ kind: 'workspace' })}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-ws`} className="text-xs">{t('team.where.workspaceName')}</Label>
            <Input id={`${id}-ws`} value={where.workspace} maxLength={64} disabled={value.busy} onChange={(e) => set({ workspace: e.target.value })} />
          </div>
        </Choice>
      </ul>
      {roles.length > 0 && <RolesBox where={where} roles={roles} disabled={value.busy} onToggle={(on) => set({ roles: on })} />}
      {controls.pack && (
        <p className="text-xs text-muted-foreground">{t('team.where.prefix', { prefix: `${controls.pack.prefix}.` })}</p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" disabled={value.busy} onClick={onCancel}>{t('team.cancel')}</Button>
        <Button disabled={value.busy || packTarget(where) === null} onClick={onNext}>{t('team.next')}</Button>
      </div>
    </div>
  );
}

function AgentsStep({ onBack }: { onBack?: () => void }) {
  const { value, controls } = useImport();
  const preview = value.preview;
  const { included } = applySummary(preview, value.choices);
  const memories = memoryBox(preview, value.choices);
  const id = React.useId();
  const unknown = preview?.unknownVariables;
  // Said below in the assistant's own words.
  const warnings = (preview?.warnings ?? []).filter((w) => w !== unknown?.warning);
  return (
    <div className="flex flex-col gap-4">
      {memories.count > 0 && (
        <label htmlFor={`${id}-memories`} className="flex cursor-pointer items-start gap-3 rounded-lg bg-muted/40 p-3">
          <input
            id={`${id}-memories`}
            type="checkbox"
            className="mt-0.5 accent-primary"
            checked={memories.on}
            disabled={value.busy}
            onChange={(event) => controls.setChoices(withMemories(preview, value.choices, event.target.checked))}
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">{t('team.memories', { count: memories.count })}</span>
            <span className="text-xs text-muted-foreground">{t('team.memoriesHint')}</span>
          </span>
        </label>
      )}
      {unknown && (
        <div className="flex flex-col gap-1 rounded-md bg-amber-500/10 p-3">
          <span className="text-sm font-medium">{t('team.variables.title')}</span>
          <span className="text-xs text-muted-foreground">{t('team.variables.body', { names: unknownList(unknown) })}</span>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-md bg-amber-500/10 p-3">
          <span className="text-sm font-medium">{t('preview.warnings')}</span>
          <WarningList items={warnings} />
        </div>
      )}
      {preview && (
        <>
          <p className="text-xs text-muted-foreground">{t('team.count', { count: preview.agents.length })}</p>
          <ul className="flex flex-col gap-3">
            {preview.agents.map((agent) => <AgentCard key={agent.sourceRef} agent={agent} team />)}
          </ul>
        </>
      )}
      {value.busy && <p role="status" className="text-sm text-muted-foreground">{t('previewing')}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {onBack && <Button variant="ghost" disabled={value.busy} onClick={onBack}>{t('team.back')}</Button>}
        {controls.dirty && (
          <Button variant="outline" disabled={value.busy} onClick={() => void controls.refresh()}>{t('team.refresh')}</Button>
        )}
        {/* What is installed is what the preview shows: a changed choice is previewed first. */}
        <Button disabled={value.busy || controls.dirty || included === 0} onClick={() => void controls.apply()}>
          {t('team.install', { count: included })}
        </Button>
      </div>
    </div>
  );
}

function TodoRow({ item, navigate }: { item: LeftToDo; navigate: Navigate }) {
  const text = item.kind === 'secret'
    ? t('team.todo.secret', { secret: item.name, agent: item.agent })
    : t(item.kind === 'mcp' ? 'team.todo.mcp' : 'team.todo.routine', { agent: item.agent, count: item.count });
  return (
    <li className="flex flex-wrap items-center gap-3 py-1">
      <span className="min-w-0 flex-1 text-sm">{text}</span>
      {item.kind === 'secret' ? (
        <Button size="sm" variant="outline" onClick={() => navigate('/secrets')}>{t('team.todo.vault')}</Button>
      ) : (
        <Button size="sm" variant="outline" onClick={() => navigate(`/edit?agent=${encodeURIComponent(item.agent)}`)}>
          {t('team.todo.open', { agent: item.agent })}
        </Button>
      )}
    </li>
  );
}

function DoneStep({ name, onClose, navigate }: { name: string; onClose: () => void; navigate: Navigate }) {
  const { value } = useImport();
  const result = value.result;
  if (!result) return null;
  const installed = result.agents.filter((a) => a.status === 'created' || a.status === 'updated');
  const leftOut = result.agents.filter((a) => a.status === 'skipped').length;
  const failed = result.agents.filter((a) => a.status === 'failed');
  const todo = leftToDo(result, value.preview, value.choices);
  const pack = result.pack;
  const where = [
    result.pack ? t('team.installedIn', { project: result.pack.project }) : null,
    installed.map((a) => a.agent ?? a.displayName).join(', ') || null,
    leftOut > 0 ? t('team.leftOut', { count: leftOut }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3 rounded-lg bg-muted/40 p-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/15 text-primary"><TeamIcon className="size-4" /></span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium">{t('team.installed', { name, count: installed.length })}</span>
          {where && <span className="truncate text-xs text-muted-foreground">{where}</span>}
        </div>
      </div>
      {failed.length > 0 && (
        <Notice tone="error">
          <ul className="flex flex-col gap-1">
            {failed.map((a) => <li key={a.sourceRef}>{a.displayName}{a.error ? `: ${a.error}` : ''}</li>)}
          </ul>
        </Notice>
      )}
      <WarningList items={result.warnings} />
      {pack && pack.roles.length > 0 && (
        <p className="text-sm">{t('team.rolesSet', { roles: pack.roles.map(roleLabel).join(', ') })}</p>
      )}
      {pack && pack.pipelines.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">{t('team.pipelines.title')}</span>
          <ul className="flex flex-col gap-1">
            {pack.pipelines.map((pipeline) => (
              <li key={pipeline.id} className="flex flex-wrap items-center gap-3 py-1">
                <span className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                  <span className="truncate">{pipeline.name}</span>
                  <span className="shrink-0 rounded bg-muted px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{t('team.pipelines.off')}</span>
                </span>
                <Button size="sm" variant="outline" onClick={() => { onClose(); navigate(`/pipelines?pipeline=${encodeURIComponent(pipeline.id)}`); }}>
                  {t('team.pipelines.open')}
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t('team.pipelines.hint')}</p>
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">{t('team.leftToDo')}</span>
        {todo.length > 0 ? (
          <ul className="flex flex-col gap-1">{todo.map((item, index) => <TodoRow key={`${item.kind}:${index}`} item={item} navigate={navigate} />)}</ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t('team.nothingLeft')}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>{t('team.done')}</Button>
        <Button onClick={() => { onClose(); navigate(result.pack ? `/agents?project=${encodeURIComponent(result.pack.project)}` : '/agents'); }}>{t('team.show')}</Button>
      </div>
    </div>
  );
}

function TeamBody({ api, request, name, navigate, onClose }: {
  api: Api;
  request: AddTeamRequest;
  name: string;
  navigate: Navigate;
  onClose: () => void;
}) {
  const { value, controls } = useImport();
  const [where, setWhere] = React.useState<TeamWhere>(NO_WHERE);
  const [tab, setTab] = React.useState<Tab>('where');
  const [already, setAlready] = React.useState(false);
  const started = React.useRef(false);

  const start = React.useCallback((installation: AddTeamRequest['installation']) => {
    setAlready(false);
    setTab('where');
    controls.setTarget(null);
    void value.submitStaged(`pack:${request.plugin}`, () => stagePack(api, request, installation, () => setAlready(true)));
  }, [api, controls, request, value]);

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    start(request.installation);
  }, [request.installation, start]);

  const pack = controls.pack;
  // An update stays on the project it was installed in: no step 1.
  const shown: Tab = value.step === 'result' ? 'done' : pack && !pack.fresh ? 'agents' : tab;
  const projects = value.preview?.projects;
  React.useEffect(() => {
    if (where.project === '' && projects?.[0]) setWhere((w) => ({ ...w, project: projects[0]!.slug }));
  }, [projects, where.project]);

  const next = async () => {
    controls.setTarget(packTarget(where), packRoles(where));
    // A place the daemon refuses (a project name taken, an unknown workspace) keeps step 1 open, its reason shown.
    if (await controls.refresh()) setTab('agents');
  };

  if (already) {
    return (
      <div className="flex flex-col gap-4">
        <Notice>{t('team.already', { name })}</Notice>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('team.done')}</Button>
          <Button variant="outline" onClick={() => start('new')}>{t('team.another')}</Button>
          <Button onClick={() => { onClose(); navigate('/agents'); }}>{t('team.show')}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Steps current={shown} />
      {value.error && <Notice tone="error">{value.error}</Notice>}
      {value.step === 'source' && value.busy && <p role="status" className="text-sm text-muted-foreground">{t('team.loading')}</p>}
      {value.step === 'source' && !value.busy && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('team.cancel')}</Button>
          <Button onClick={() => start(request.installation)}>{t('team.retry')}</Button>
        </div>
      )}
      {value.step === 'preview' && shown === 'where' && (
        <WhereStep where={where} onChange={setWhere} onCancel={onClose} onNext={() => void next()} />
      )}
      {value.step === 'preview' && shown === 'agents' && (
        <AgentsStep onBack={pack?.fresh ? () => setTab('where') : undefined} />
      )}
      {shown === 'done' && <DoneStep name={name} onClose={onClose} navigate={navigate} />}
    </div>
  );
}

function TeamDialog({ api, request, navigate, onClose }: { api: Api; request: AddTeamRequest; navigate: Navigate; onClose: () => void }) {
  const name = request.label ?? request.plugin;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* Inline sizes: a plugin's arbitrary Tailwind values are not compiled by the product. */}
      <DialogContent style={{ maxWidth: 720, maxHeight: '85vh', overflowY: 'auto' }}>
        <DialogHeader>
          <DialogTitle>{t('team.title', { name })}</DialogTitle>
          <DialogDescription>{t('team.description')}</DialogDescription>
        </DialogHeader>
        {/* Closing unmounts the provider, which discards what was staged. */}
        <AgentImportProvider api={api} team={request}>
          <TeamBody api={api} request={request} name={name} navigate={navigate} onClose={onClose} />
        </AgentImportProvider>
      </DialogContent>
    </Dialog>
  );
}

/** Paints the assistant for the request waiting, if any. */
function TeamHost({ api, navigate }: { api: Api; navigate: Navigate }) {
  const current = React.useSyncExternalStore(watch, () => pending, () => null);
  if (!current) return null;
  // Keyed by the request: a new one starts a fresh assistant.
  return <TeamDialog key={current.seq} api={api} request={current.request} navigate={navigate} onClose={() => setPending(null)} />;
}

/**
 * "Add a team" next to "Import agents": a two-entry menu. A pack is a plugin,
 * installed by the app's own install sheet, which a plugin cannot open: the
 * first entry leads to the Plugins page (its Team filter), and the app opens
 * the assistant when the pack is enabled. The second asks the app for the
 * enabled packs ({@link PICK_TEAM_EVENT}), which a plugin cannot list.
 */
export function AddTeamEntry({ api, navigate, menuItem = false }: { api: Api; navigate: Navigate; menuItem?: boolean }) {
  const pickInstalled = () => { if (!requestTeamPicker()) navigate('/plugins?t=team'); };
  if (menuItem) {
    // The two entries straight in the Agents page menu (`agents.action`): a
    // menu inside a menu would be one gesture too many.
    return (
      <>
        <MenuActionItem icon={<svg {...ICON}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" /></svg>} onClick={() => navigate('/plugins?t=team')}>
          {t('addTeam.fromFile')}
        </MenuActionItem>
        <MenuActionItem icon={<TeamIcon />} onClick={pickInstalled}>{t('addTeam.installed')}</MenuActionItem>
        <TeamHost api={api} navigate={navigate} />
      </>
    );
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {/* Same size, icon and gap as the bar's own entries. */}
          <Button size="sm" variant="outline" className="h-7 shrink-0 gap-1.5 px-2.5 text-[11.5px] font-medium">
            <TeamIcon className="size-3.5" />
            {t('addTeam.open')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" side="top">
          <DropdownMenuItem onSelect={() => navigate('/plugins?t=team')} className="items-start gap-2">
            <svg {...ICON} className="mt-0.5 size-3.5 shrink-0"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" /></svg>
            <span className="flex flex-col">
              <span className="text-sm">{t('addTeam.fromFile')}</span>
              <span className="text-xs text-muted-foreground">{t('addTeam.fromFileHint')}</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={pickInstalled} className="items-start gap-2">
            <TeamIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="flex flex-col">
              <span className="text-sm">{t('addTeam.installed')}</span>
              <span className="text-xs text-muted-foreground">{t('addTeam.installedHint')}</span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <TeamHost api={api} navigate={navigate} />
    </>
  );
}
