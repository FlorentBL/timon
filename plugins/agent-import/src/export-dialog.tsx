/**
 * "Export" in the action bar of the Agents page (SUG-0084): pick some
 * agents, or all, and download the archive another Timon imports. The list
 * and the archive come from the plugin's own routes (`agents`, `export`),
 * which only show what the signed-in account reads.
 *
 * The same dialog exports a team pack (a switch at the top, the archive
 * staying the default): a name and a version, the agents, and "What leaves
 * this machine", answered by `export/pack/preview` before the zip exists.
 */
import React from 'react';
import type { ComponentType, ReactNode } from 'react';
import * as ui from '@timon/ui';
import type { ClientContext } from '@timon-ai/sdk';
import {
  EXPORT_DIALOG_MAX, exportBody, exportFailureKey, exportFileName, kept, toggled, toggledAll, type ExportableAgent,
} from './export-state.js';
import type { PackExportInclude, PackExportPreview } from './contract.js';
import { packExportBody } from './team-state.js';
import { roleLabel } from './role-label.js';
import messages from './messages.json';

const t = ui.createTranslator(messages);

type Children = { children?: ReactNode };
// The SDK leaves React out of its types; narrowed at this boundary.
const Button = ui.Button as ComponentType<Children & {
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'default' | 'outline' | 'ghost';
  size?: 'sm' | 'default';
  className?: string;
}>;
const MenuActionItem = ui.MenuActionItem as ComponentType<Children & { icon?: ReactNode; onClick?: () => void }>;
const Switch = ui.Switch as ComponentType<{
  id?: string;
  checked: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  onCheckedChange: (checked: boolean) => void;
}>;
const Label = ui.Label as ComponentType<Children & { htmlFor?: string; className?: string }>;
const Input = ui.Input as ComponentType<{
  id?: string;
  value: string;
  disabled?: boolean;
  maxLength?: number;
  'aria-invalid'?: boolean;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
}>;
const Dialog = ui.Dialog as ComponentType<Children & { open: boolean; onOpenChange: (open: boolean) => void }>;
const DialogContent = ui.DialogContent as ComponentType<Children & { className?: string; style?: React.CSSProperties }>;
const DialogHeader = ui.DialogHeader as ComponentType<Children>;
const DialogTitle = ui.DialogTitle as ComponentType<Children>;
const DialogDescription = ui.DialogDescription as ComponentType<Children>;

type Api = ClientContext['api'];

async function bodyOf(response: Response): Promise<unknown> {
  try { return await response.json() as unknown; } catch { return null; }
}

/** Hands a file to the browser as a download. */
export function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type ExportKind = 'archive' | 'pack';

const LOCK = (
  <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect width="18" height="11" x="3" y="11" rx="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);

/** One row of "What leaves this machine": a fixed answer, or a switch. */
function LeaveRow({ label, hint, fixed, checked, disabled, onChange }: {
  label: string;
  hint?: string;
  fixed?: 'included' | 'never';
  checked?: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
}) {
  const id = React.useId();
  return (
    <li className="flex items-center gap-3 py-1">
      <Label htmlFor={fixed ? undefined : id} className="min-w-0 flex-1 text-sm font-normal">
        {label}
        {hint && <span className="text-xs text-muted-foreground"> · {hint}</span>}
      </Label>
      {fixed === 'included' && <span className="shrink-0 text-xs text-muted-foreground">✓ {t('export.leaves.included')}</span>}
      {fixed === 'never' && <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">{LOCK}{t('export.leaves.never')}</span>}
      {!fixed && onChange && <Switch id={id} checked={checked === true} disabled={disabled} onCheckedChange={onChange} />}
    </li>
  );
}

function ExportBody({ api, kind }: { api: Api; kind: ExportKind }) {
  const [agents, setAgents] = React.useState<ExportableAgent[] | null>(null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const [label, setLabel] = React.useState('');
  const [version, setVersion] = React.useState('1.0.0');
  // Only what the user switched: the daemon answers the defaults (memories from Settings).
  const [include, setInclude] = React.useState<Partial<PackExportInclude>>({});
  const [packPreview, setPackPreview] = React.useState<PackExportPreview | null>(null);
  const [previewing, setPreviewing] = React.useState(false);
  const id = React.useId();

  React.useEffect(() => {
    let live = true;
    (async () => {
      try {
        const response = await api('agents');
        const json = await bodyOf(response);
        if (!live) return;
        if (!response.ok) {
          setError(t(exportFailureKey(response.status, json)));
          setAgents([]);
          return;
        }
        const list = (json as { agents?: ExportableAgent[] } | null)?.agents ?? [];
        setAgents(list);
        setSelected((current) => kept(current, list));
      } catch {
        if (live) { setError(t('export.errors.network')); setAgents([]); }
      }
    })();
    return () => { live = false; };
  }, [api]);

  const body = exportBody(selected);
  const packBody = kind === 'pack' ? packExportBody(selected, label, version, include) : null;
  const packKey = packBody ? JSON.stringify(packBody) : null;

  // What the pack will hold, asked again a moment after the last change.
  React.useEffect(() => {
    if (!packKey) { setPackPreview(null); setPreviewing(false); setError(null); return; }
    let live = true;
    setPreviewing(true);
    const timer = setTimeout(() => {
      (async () => {
        try {
          const response = await api('export/pack/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: packKey });
          const json = await bodyOf(response);
          if (!live) return;
          if (!response.ok) { setError(t(exportFailureKey(response.status, json))); setPackPreview(null); return; }
          setError(null);
          setPackPreview(json as PackExportPreview);
        } catch {
          if (live) setError(t('export.errors.network'));
        } finally {
          if (live) setPreviewing(false);
        }
      })();
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [api, packKey]);

  const runPack = async () => {
    // Only the body the preview answered for: the zip is what the box showed.
    if (!packKey || !packPreview || previewing) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const response = await api('export/pack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: packKey });
      if (!response.ok) {
        setError(t(exportFailureKey(response.status, await bodyOf(response))));
        return;
      }
      save(await response.blob(), packPreview.fileName);
      setDone(t('export.pack.done', { file: packPreview.fileName }));
    } catch {
      setError(t('export.errors.network'));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (kind === 'pack') return runPack();
    if (!body) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const response = await api('export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) {
        setError(t(exportFailureKey(response.status, await bodyOf(response))));
        return;
      }
      save(await response.blob(), exportFileName(new Date()));
      setDone(t('export.done', { count: body.agents.length }));
    } catch {
      setError(t('export.errors.network'));
    } finally {
      setBusy(false);
    }
  };

  if (agents === null) return <p className="text-sm text-muted-foreground">{t('export.loading')}</p>;
  const everyone = agents.length > 0 && agents.every((a) => selected.includes(a.name));
  const shownInclude: PackExportInclude = { memories: false, identityDocs: false, secretNames: false, roles: true, pipelines: true, ...packPreview?.include, ...include };
  const packInvalid = kind === 'pack' && selected.length > 0 && selected.length <= EXPORT_DIALOG_MAX && (label.trim() !== '' || version.trim() !== '1.0.0') && packBody === null;
  const switchOf = (key: keyof PackExportInclude) => (checked: boolean) => setInclude((current) => ({ ...current, [key]: checked }));
  const scrubbed = packPreview?.scrubbed;
  return (
    <div className="flex flex-col gap-4">
      {kind === 'pack' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-label`} className="text-xs">{t('export.pack.name')}</Label>
            <Input id={`${id}-label`} value={label} maxLength={100} disabled={busy} aria-invalid={packInvalid} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-version`} className="text-xs">{t('export.pack.version')}</Label>
            <Input id={`${id}-version`} value={version} maxLength={60} disabled={busy} aria-invalid={packInvalid} onChange={(e) => setVersion(e.target.value)} />
          </div>
        </div>
      )}
      {agents.length === 0 && !error && <p className="text-sm text-muted-foreground">{t('export.empty')}</p>}
      {agents.length > 0 && (
        <>
          <div className="flex items-center gap-3">
            <Switch
              id={`${id}-all`}
              checked={everyone}
              disabled={busy}
              onCheckedChange={() => setSelected((current) => toggledAll(current, agents))}
            />
            <Label htmlFor={`${id}-all`} className="text-sm font-medium">{t('export.all', { count: agents.length })}</Label>
          </div>
          <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
            {agents.map((agent, index) => (
              <li key={agent.name} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/40">
                <Switch
                  id={`${id}-${index}`}
                  checked={selected.includes(agent.name)}
                  disabled={busy}
                  onCheckedChange={() => setSelected((current) => toggled(current, agent.name))}
                />
                <Label htmlFor={`${id}-${index}`} className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">{agent.name}</span>
                  {(agent.role || agent.project) && (
                    <span className="truncate text-xs text-muted-foreground">
                      {[agent.role, agent.project].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </Label>
              </li>
            ))}
          </ul>
        </>
      )}
      {kind === 'archive' && <p className="rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">{t('export.secrets')}</p>}
      {kind === 'pack' && (
        <section aria-label={t('export.leaves.title')} className="flex flex-col gap-1.5 rounded-lg bg-muted/40 p-3">
          <h3 className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">{t('export.leaves.title')}</h3>
          <ul className="flex flex-col">
            <LeaveRow label={t('export.leaves.base')} fixed="included" />
            <LeaveRow label={t('export.leaves.paths')} fixed="never" />
            <LeaveRow label={t('export.leaves.history')} fixed="never" />
            <LeaveRow label={t('export.leaves.memories')} hint={t('export.leaves.memoriesHint')} checked={shownInclude.memories} disabled={busy} onChange={switchOf('memories')} />
            <LeaveRow label={t('export.leaves.docs')} checked={shownInclude.identityDocs} disabled={busy} onChange={switchOf('identityDocs')} />
            <LeaveRow label={t('export.leaves.secretNames')} checked={shownInclude.secretNames} disabled={busy} onChange={switchOf('secretNames')} />
            <LeaveRow
              label={t('export.leaves.roles')}
              hint={shownInclude.roles && packPreview ? Object.keys(packPreview.roles).map(roleLabel).join(', ') || t('export.leaves.none') : undefined}
              checked={shownInclude.roles}
              disabled={busy}
              onChange={switchOf('roles')}
            />
            <LeaveRow
              label={t('export.leaves.pipelines')}
              hint={shownInclude.pipelines && packPreview ? packPreview.pipelines.join(', ') || t('export.leaves.none') : undefined}
              checked={shownInclude.pipelines}
              disabled={busy}
              onChange={switchOf('pipelines')}
            />
          </ul>
          {previewing && <p role="status" className="text-xs text-muted-foreground">{t('export.leaves.loading')}</p>}
          {!previewing && scrubbed && scrubbed.paths + scrubbed.emails + scrubbed.tokens > 0 && (
            <p className="text-xs text-muted-foreground">{t('export.leaves.scrubbed', scrubbed)}</p>
          )}
          {!previewing && packPreview && packPreview.warnings.length > 0 && (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
              {packPreview.warnings.map((w, i) => <li key={`${i}:${w}`}>{w}</li>)}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">{t('export.leaves.footer')}</p>
        </section>
      )}
      {packInvalid && <p role="alert" className="text-sm text-destructive">{t('export.pack.invalid')}</p>}
      {selected.length > EXPORT_DIALOG_MAX && (
        <p role="alert" className="text-sm text-destructive">{t('export.tooMany', { max: EXPORT_DIALOG_MAX })}</p>
      )}
      {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {done && <p role="status" className="text-sm text-muted-foreground">{done}</p>}
      <div className="flex justify-end">
        {kind === 'archive' ? (
          <Button disabled={busy || body === null} onClick={() => void run()}>
            {busy ? t('export.running') : t('export.run', { count: selected.length })}
          </Button>
        ) : (
          <Button disabled={busy || previewing || packBody === null || packPreview === null} onClick={() => void run()}>
            {busy ? t('export.running') : t('export.pack.run', { count: selected.length })}
          </Button>
        )}
      </div>
    </div>
  );
}

function ExportDialog({ api, open, onOpenChange }: { api: Api; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [kind, setKind] = React.useState<ExportKind>('archive');
  React.useEffect(() => { if (!open) setKind('archive'); }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Inline sizes: a plugin's arbitrary Tailwind values are not compiled by the product. */}
      <DialogContent style={{ maxWidth: 560, maxHeight: '85vh', overflowY: 'auto' }}>
        <DialogHeader>
          <DialogTitle>{t('export.title')}</DialogTitle>
          <DialogDescription>{t(kind === 'pack' ? 'export.packDescription' : 'export.description')}</DialogDescription>
        </DialogHeader>
        <div role="radiogroup" aria-label={t('export.kind')} className="inline-flex items-center gap-1 self-start rounded-lg bg-muted p-1">
          {(['archive', 'pack'] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={kind === option}
              onClick={() => setKind(option)}
              className={ui.cn(
                'rounded-md px-3 py-1.5 text-xs font-medium transition-all',
                kind === option ? 'bg-background text-foreground shadow' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`export.kind.${option}`)}
            </button>
          ))}
        </div>
        {/* Not keyed by the kind: the selection survives the switch. */}
        {open && <ExportBody api={api} kind={kind} />}
      </DialogContent>
    </Dialog>
  );
}

/** Export from the Agents page menu or a legacy toolbar. */
export function ExportEntry({ api, menuItem = false }: { api: Api; menuItem?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const glyph = (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m17 8-5-5-5 5" />
      <path d="M12 3v12" />
    </svg>
  );
  return (
    <>
      {/* In the menu, the product's own entry: same size, same hover, a picto that follows it. */}
      {menuItem
        ? <MenuActionItem icon={glyph} onClick={() => setOpen(true)}>{t('export.open')}</MenuActionItem>
        : (
          <Button size="sm" variant="outline" className="h-7 shrink-0 gap-1.5 px-2.5 text-[11.5px] font-medium" onClick={() => setOpen(true)}>
            {glyph}
            {t('export.open')}
          </Button>
        )}
      <ExportDialog api={api} open={open} onOpenChange={setOpen} />
    </>
  );
}

const MenuItem = ui.DropdownMenuItem as ComponentType<Children & { onSelect?: () => void; disabled?: boolean }>;

/**
 * Every other entry of an agent's menu leads with an icon; without one this
 * label would sit out of line. Drawn inline: `@timon/ui` hands out no icons
 * and the plugin bundles no icon set.
 */
function DownloadGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 15V3" />
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5" />
    </svg>
  );
}

/** Downloads the archive of one agent; resolves the message key of a failure, `null` on success. */
export async function exportOne(api: Api, name: string): Promise<string | null> {
  const body = exportBody([name]);
  if (!body) return 'export.errors.invalid';
  try {
    const response = await api('export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) return exportFailureKey(response.status, await bodyOf(response));
    save(await response.blob(), exportFileName(new Date()));
    return null;
  } catch {
    return 'export.errors.network';
  }
}

/**
 * "Export" in the menu of one agent (`agent.menu.item`): the archive of that
 * agent alone, straight to the downloads. The menu closes on select and takes
 * this entry with it, so a refusal is said in Timon's own dialog rather than
 * in state that would no longer be painted.
 */
export function ExportAgentMenuItem({ api }: { api: Api }) {
  const agent = ui.useAgentMenuItem();
  if (!agent) return null;
  return (
    <MenuItem
      onSelect={() => {
        void exportOne(api, agent.name).then((failure) => {
          if (failure) void ui.confirmAction({ title: t('export.failed', { name: agent.name }), description: t(failure), confirmLabel: t('export.ok') });
        });
      }}
    >
      <DownloadGlyph />{t('export.one')}
    </MenuItem>
  );
}
