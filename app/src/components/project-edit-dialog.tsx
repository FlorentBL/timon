'use client';

/**
 * A project's window: creation and editing, shared by every view.
 *
 * The input contract is a slug, not a project object: a caller with only a
 * card at hand (the grid) does not have to carry every field of the record.
 * The window therefore reads the record itself when it edits.
 *
 * Split in two, the shape of a replaceable dialog (`job-dialog.tsx`): the
 * host, `ProjectEditDialog`, is what the agents grid, a project's card, the
 * canvas and the chat's project menu open; it reads the record and keeps
 * every call to the daemon (write, delete, the fate of the agents left). The
 * product's window, `ProductProjectEditDialog`, reads them from
 * `useProjectEditDialog()` and only paints and holds the draft: the project's
 * side panel (`project-panel/`), a drawer on a phone. It becomes the fallback
 * of the reserved slot `project.edit.dialog` once the next client API
 * declares it.
 *
 * The window stays open after a write: a field saved from the panel's
 * Project tab leaves the panel where it was, and a creation turns into the
 * edition of the new project, its form saving each field from then on.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { t } from '@/lib/i18n';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { apiErrorMessage, parseApiError } from '@/lib/api-error';
import { announceProjectsChanged } from '@/hooks/use-project-meta';
import { ProductProjectPanel } from '@/components/project-panel/project-panel';
import {
  ProjectEditDialogContext, useProjectEditDialog,
  type ProjectAgentsChoice, type ProjectAgentsFate, type ProjectEditDialogValue, type ProjectEditFields, type ProjectWriteResult,
} from './project-edit-dialog-context';

type Project = {
  slug: string;
  name?: string | null;
  color?: string | null;
  icon?: string | null;
  workspace?: string | null;
  cwd?: string | null;
  speech?: string | null;
  status?: string | null;
};

const SLUG_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** The fields a write carries besides the slug. */
const WRITTEN: readonly (keyof ProjectEditFields)[] = ['name', 'color', 'icon', 'workspace', 'cwd', 'speech', 'status'];

const EMPTY_RECORD: ProjectEditFields = { slug: '', name: '', color: '', icon: '', workspace: '', cwd: '', speech: '', status: '' };

/** The daemon's words for a slug another project holds (`createProject`, projects.ts). */
const TAKEN = /already exists/i;

/**
 * The field a refusal of several fields is about, read from the daemon's
 * English (the zod path that starts it, or the words of `project-service.ts`):
 * the panel shows it under that field. `null` when it names none.
 */
export function fieldOfRefusal(message: string): keyof ProjectEditFields | null {
  const path = /^(name|color|icon|workspace|cwd|speech|status|slug)\b\s*:/.exec(message.trim());
  if (path) return path[1] as keyof ProjectEditFields;
  if (TAKEN.test(message) || /\bslug\b/i.test(message)) return 'slug';
  if (/\bcwd\b|working directory/i.test(message)) return 'cwd';
  if (/\bworkspace\b/i.test(message)) return 'workspace';
  if (/\bicon\b/i.test(message)) return 'icon';
  return null;
}

/** Slugs of the other projects, offered as the destination of the agents. */
async function otherProjects(slug: string): Promise<string[]> {
  try {
    const r = await fetch('/api/ui/projects', { cache: 'no-store' });
    if (!r.ok) return [];
    const j = (await r.json()) as { projects?: Project[] };
    return (j.projects ?? []).map((p) => p.slug).filter((s) => s.toLowerCase() !== slug.toLowerCase()).sort();
  } catch {
    return [];
  }
}

export type ProjectEditDialogProps = {
  /** `null` = creation; otherwise the slug of the project to edit. */
  slug: string | null;
  /** The tab to open on (`settings`…); the overview when absent. */
  tab?: string;
  /** Called after a successful write: the caller reloads its list. */
  onSaved: () => void;
  onClose: () => void;
};

/** What a save answers when the daemon cannot use the cwd it just accepted. */
type CwdWarning = { field: string; error: 'missing' | 'denied' | 'not-a-directory'; code: string; path: string };

export function ProjectEditDialog({ slug: openedOn, tab: initialTab, onSaved, onClose }: ProjectEditDialogProps): ReactElement {
  // A creation that succeeds moves the window onto the new project.
  const [editingSlug, setEditingSlug] = useState<string | null>(openedOn);
  useEffect(() => { setEditingSlug(openedOn); }, [openedOn]);
  const [project, setProject] = useState<{ slug: string; fields: ProjectEditFields } | null>(null);
  // The record as the last write left it, read by writes still in flight.
  const recordRef = useRef(project);
  recordRef.current = project;
  const [busy, setBusy] = useState<ProjectEditDialogValue['busy']>(null);
  // Set when the daemon refuses to delete a project that still has agents: the user picks their fate.
  const [fate, setFate] = useState<ProjectAgentsFate | null>(null);

  // The full record is not in the props: read it again on open.
  useEffect(() => {
    // A creation already wrote the record of its new project: no blank beat while it is read again.
    setProject((before) => (before && before.slug === editingSlug ? before : null));
    setFate(null);
    if (editingSlug === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch('/api/ui/projects', { cache: 'no-store' });
        if (!r.ok) return;
        const j = (await r.json()) as { projects?: Project[] };
        const p = (j.projects ?? []).find((x) => x.slug === editingSlug);
        if (!p || cancelled) return;
        setProject({
          slug: editingSlug,
          fields: {
            slug: p.slug,
            name: p.name ?? '',
            color: p.color ?? '',
            icon: p.icon ?? '',
            workspace: p.workspace ?? '',
            cwd: p.cwd ?? '',
            speech: p.speech ?? '',
            status: p.status ?? '',
          },
        });
      } catch {
        /* unreadable record: the form keeps the slug alone rather than going blank */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [editingSlug]);

  // Several fields can be in flight at once (each field saves on its own): the window is busy until the last one answers.
  const writes = useRef(0);
  const [savedAt, setSavedAt] = useState(0);

  /** Sends one write and says how it went; the record shown follows it. */
  const write = useCallback(async (
    slug: string,
    isEdit: boolean,
    body: Record<string, string>,
    sent: readonly (keyof ProjectEditFields)[],
  ): Promise<ProjectWriteResult> => {
    writes.current += 1;
    setBusy('save');
    try {
      const url = isEdit
        ? `/api/ui/projects/${encodeURIComponent(slug)}/meta`
        : '/api/ui/projects';
      const r = await fetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const j: unknown = await r.json().catch(() => ({}));
        const detail = parseApiError(j);
        const english = String(detail?.params.detail ?? detail?.message ?? '');
        // One field sent: the refusal is about it, whatever the daemon's words.
        const field = sent.length === 1 ? sent[0] ?? null : fieldOfRefusal(english);
        const error = field === 'slug' && TAKEN.test(english) ? t('projectPanel.slugTaken') : apiErrorMessage(j, { status: r.status });
        return { ok: false, field, error: error.slice(0, 240) };
      }
      if (!isEdit) toast.success(t('projectsPage.created', { slug }));
      // A privileged save is accepted even when the daemon cannot use the path:
      // say so now, not when a card later shows an empty signal row.
      const saved = await r.json().catch(() => ({})) as { meta?: { color?: string | null }; warnings?: CwdWarning[] };
      for (const w of saved.warnings ?? []) {
        if (w.field !== 'cwd') continue;
        const key = w.error === 'denied' ? 'cwdWarnDenied'
          : w.error === 'not-a-directory' ? 'cwdWarnNotDirectory'
          : 'cwdWarnMissing';
        toast.warning(t(`projectsPage.${key}`, { path: w.path, code: w.code }));
      }
      // A field the daemon did not receive kept its value: the record shown keeps it too.
      const kept = recordRef.current?.slug === slug ? recordRef.current.fields : { ...EMPTY_RECORD, slug };
      const fields: ProjectEditFields = { ...kept, slug };
      for (const key of Object.keys(body) as (keyof ProjectEditFields)[]) {
        if (key in fields) fields[key] = body[key] ?? '';
      }
      // A colour put back on auto is the one the daemon drew: show that one.
      if (body.color === '') fields.color = saved.meta?.color ?? '';
      recordRef.current = { slug, fields };
      setProject(recordRef.current);
      setSavedAt(Date.now());
      announceProjectsChanged();
      onSaved();
      if (!isEdit) setEditingSlug(slug);
      return { ok: true, fields };
    } catch (e) {
      return { ok: false, field: sent.length === 1 ? sent[0] ?? null : null, error: String((e as Error).message || e).slice(0, 240) };
    } finally {
      writes.current -= 1;
      if (writes.current === 0) setBusy(null);
    }
  }, [onSaved]);

  const save = useCallback(async (draft: ProjectEditFields): Promise<ProjectWriteResult> => {
    const slug = draft.slug.trim();
    if (!draft.name.trim()) return { ok: false, field: 'name', error: t('projectPanel.nameRequired') };
    if (!SLUG_RE.test(slug)) return { ok: false, field: 'slug', error: t('projectsPage.invalidSlug') };
    const body: Record<string, string> = { slug };
    const sent: (keyof ProjectEditFields)[] = [];
    for (const key of WRITTEN) {
      const value = draft[key].trim();
      if (value) {
        body[key] = value;
        sent.push(key);
      }
    }
    const isEdit = !!editingSlug;
    // An emptied colour is the one field sent empty: it puts the project back on
    // its auto colour. Only when the record had one, so an unread record clears nothing.
    const stored = project?.slug === slug ? project.fields.color : '';
    if (isEdit && !draft.color.trim() && stored) body.color = '';
    return write(slug, isEdit, body, ['slug', ...sent]);
  }, [editingSlug, project, write]);

  const update = useCallback(async (patch: Partial<Omit<ProjectEditFields, 'slug'>>): Promise<ProjectWriteResult> => {
    const keys = (Object.keys(patch) as (keyof typeof patch)[]).filter((key) => WRITTEN.includes(key));
    if (!editingSlug) return { ok: false, field: keys[0] ?? null, error: t('projectPanel.notCreated') };
    if (patch.name !== undefined && !patch.name.trim()) return { ok: false, field: 'name', error: t('projectPanel.nameRequired') };
    const body: Record<string, string> = { slug: editingSlug };
    for (const key of keys) body[key] = (patch[key] ?? '').trim();
    return write(editingSlug, true, body, keys);
  }, [editingSlug, write]);

  /** `query` is empty on the first attempt; the daemon answers 409 with the agent list when some are left. */
  const removeWith = useCallback(async (query: string): Promise<boolean> => {
    if (!editingSlug) return false;
    setBusy('delete');
    try {
      const r = await fetch(`/api/ui/projects/${encodeURIComponent(editingSlug)}${query}`, {
        method: 'DELETE',
      });
      if (r.status === 409) {
        const j = (await r.json().catch(() => ({}))) as { agents?: string[] };
        const others = await otherProjects(editingSlug);
        setFate({ agents: j.agents ?? [], others });
        return false;
      }
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(apiErrorMessage(j, { status: r.status }));
      }
      toast.success(t('projectsPage.deleted', { slug: editingSlug }));
      announceProjectsChanged();
      onSaved();
      onClose();
      return true;
    } catch (e) {
      toast.error(String((e as Error).message || e).slice(0, 120));
      return false;
    } finally {
      setBusy(null);
    }
  }, [editingSlug, onSaved, onClose]);

  const remove = useCallback(async (): Promise<boolean> => {
    if (!editingSlug) return false;
    if (!(await confirmAction({ title: t('projectsPage.deleteConfirm', { slug: editingSlug }), confirmLabel: t('confirmDialog.delete'), destructive: true }))) return false;
    return removeWith('');
  }, [editingSlug, removeWith]);

  const settleFate = useCallback(async (choice: ProjectAgentsChoice | null): Promise<boolean> => {
    setFate(null);
    if (!choice) return false;
    const query = choice.mode === 'move' ? `?agents=move&to=${encodeURIComponent(choice.to)}` : `?agents=${choice.mode}`;
    return removeWith(query);
  }, [removeWith]);

  const value = useMemo<ProjectEditDialogValue>(() => ({
    slug: editingSlug,
    // A creation that turns into an edition stays on the first tab, whatever the opener asked.
    initialTab: editingSlug !== null && editingSlug === openedOn ? initialTab : undefined,
    // A record read for the project open before is not this one's.
    project: project && project.slug === editingSlug ? project.fields : null,
    busy,
    save,
    update,
    savedAt,
    remove: editingSlug ? remove : null,
    fate: editingSlug ? fate : null,
    settleFate,
    close: onClose,
  }), [editingSlug, openedOn, initialTab, project, busy, save, update, savedAt, remove, fate, settleFate, onClose]);

  return (
    <ProjectEditDialogContext.Provider value={value}>
      <ProductProjectEditDialog />
    </ProjectEditDialogContext.Provider>
  );
}

/**
 * The product's window: the project's side panel (`project-panel/`), and the
 * question of the agents' fate when a deletion is refused for them, which
 * stays a dialog.
 */
export function ProductProjectEditDialog(): ReactElement | null {
  const host = useProjectEditDialog();
  if (!host) return null;
  return (
    <>
      <ProductProjectPanel />
      <ProjectAgentsFateDialog />
    </>
  );
}

/** A refused deletion: move, detach or delete the agents left, then delete again. */
function ProjectAgentsFateDialog(): ReactElement | null {
  const host = useProjectEditDialog();
  const editingSlug = host?.slug ?? null;
  const fate = host?.fate ?? null;
  const [fateMode, setFateMode] = useState<'delete' | 'detach' | 'move'>('move');
  const [fateTarget, setFateTarget] = useState('');

  // A refused deletion: preselect the first other project, or detaching when there is none.
  useEffect(() => {
    if (!fate) return;
    setFateTarget(fate.others[0] ?? '');
    setFateMode(fate.others.length ? 'move' : 'detach');
  }, [fate]);

  if (!host) return null;
  const dropFate = () => { void host.settleFate(null); };

  async function confirmFate() {
    await host?.settleFate(fateMode === 'move' ? { mode: 'move', to: fateTarget } : { mode: fateMode });
  }

  return (
    <>
      {fate && editingSlug && (
        <Dialog open onOpenChange={(v) => { if (!v) dropFate(); }}>
          <DialogContent className="sm:max-w-[460px]">
            <DialogHeader>
              <DialogTitle>{t('projectsPage.fateTitle', { slug: editingSlug, count: fate.agents.length })}</DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-3 text-[13px]">
              <div className="text-[11px] text-muted-foreground">
                {fate.agents.slice(0, 8).join(', ')}{fate.agents.length > 8 ? ` +${fate.agents.length - 8}` : ''}
              </div>
              {(['move', 'detach', 'delete'] as const).map((mode) => (
                <label
                  key={mode}
                  className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 ${fateMode === mode ? (mode === 'delete' ? 'border-destructive/60 bg-destructive/5' : 'border-primary/60 bg-primary/5') : 'border-border'} ${mode === 'move' && !fate.others.length ? 'opacity-50' : ''}`}
                >
                  <input
                    type="radio"
                    name="project-agents-fate"
                    className="mt-1"
                    checked={fateMode === mode}
                    disabled={mode === 'move' && !fate.others.length}
                    onChange={() => setFateMode(mode)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{t(`projectsPage.fate.${mode}`)}</span>
                    <span className="block text-[11px] text-muted-foreground">{t(`projectsPage.fate.${mode}Hint`)}</span>
                    {mode === 'move' && fateMode === 'move' && (
                      <select
                        aria-label={t('projectsPage.fate.target')}
                        className="mt-1.5 h-8 w-full rounded-md border border-input bg-background px-2 text-xs [@media_(pointer:coarse)]:text-[16px]"
                        value={fateTarget}
                        onChange={(e) => setFateTarget(e.target.value)}
                      >
                        {fate.others.map((other) => <option key={other} value={other}>{other}</option>)}
                      </select>
                    )}
                  </span>
                </label>
              ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={dropFate}>{t('common.cancel')}</Button>
              <Button
                variant={fateMode === 'delete' ? 'destructive' : 'default'}
                disabled={fateMode === 'move' && !fateTarget}
                onClick={() => void confirmFate()}
              >
                {t('projectsPage.fate.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
