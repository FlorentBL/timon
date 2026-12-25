'use client';

/**
 * The project's form: the panel's first section, Project, and the whole of
 * a creation. Every field is open at once under a short label (name, slug,
 * colour and auto, logo, workspace, working directory, description): the
 * maintainer found a field that only opened on a click, then saved on a
 * button, far too heavy for a panel opened to change one thing.
 *
 * Editing saves by itself: a text field once left or after a short pause in
 * the typing, a choice (the workspace, the colour's Auto, the logo) at once.
 * Each field has its own lane: one write in flight at most, the last value
 * typed meanwhile queued behind it, nothing sent when the value did not
 * change. A refusal stays under its field with what was typed.
 *
 * A creation keeps every field in its draft until Create: the name and the
 * slug are required, and the slug is the project's for good (the daemon has
 * no rename). Once created, the form saves each field the same way.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { reportDirectoryPick, useDirectoryPicker } from '@/components/directory-browser';
import { LogoField } from '@/components/logo-field';
import { WorkspaceLogo } from '@/components/workspace-logo';
import { useProjectEditDialog, type ProjectEditFields, type ProjectWriteResult } from '@/components/project-edit-dialog-context';
import { t } from '@/lib/i18n';
import { autoColor, isIconUrl } from '@/lib/project-visual';
import { cn } from '@/lib/utils';
import { BROKEN_TEXT, IconAction, PanelBlock } from './panel-rows';
import type { ProjectSectionProps } from './project-tabs';
import type { ProjectWorkspace } from './use-project-panel-data';

export type ProjectField = keyof ProjectEditFields;
/** The fields a saved project can still change: all but its slug. */
type SavedField = Exclude<ProjectField, 'slug'>;

export const EMPTY_FIELDS: ProjectEditFields = { slug: '', name: '', color: '', icon: '', workspace: '', cwd: '', speech: '', status: '' };

const SAVED_FIELDS: readonly SavedField[] = ['name', 'color', 'icon', 'workspace', 'cwd', 'speech', 'status'];

/** The pause in the typing after which a text field saves. */
export const SAVE_PAUSE_MS = 600;

/** The Select's value for "no workspace": Radix keeps the empty string for its placeholder. */
const NO_WORKSPACE = ':none';

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/** The colour the project shows: its own, else the one drawn from its name. */
export function shownColor(fields: Pick<ProjectEditFields, 'color' | 'name' | 'slug'>): string {
  return fields.color.trim() || autoColor(fields.name || fields.slug || 'project');
}

/**
 * Whether the project shows the colour drawn from its name: none stored, or the
 * very one the daemon stores for "auto" (it always writes a colour).
 */
export function isAutoColor(fields: Pick<ProjectEditFields, 'color' | 'name' | 'slug'>): boolean {
  const own = fields.color.trim().toLowerCase();
  return !own || own === autoColor(fields.name || fields.slug || 'project').toLowerCase();
}

/** A project's round mark: its logo, its emoji, or its initials on its colour. */
export function ProjectMark({ fields, size = 40 }: { fields: Pick<ProjectEditFields, 'color' | 'name' | 'slug' | 'icon'>; size?: number }): ReactElement {
  const color = shownColor(fields);
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold uppercase"
      style={{ width: size, height: size, background: `color-mix(in srgb, ${color} 18%, transparent)`, color, fontSize: size * 0.36 }}
    >
      {isIconUrl(fields.icon)
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={fields.icon} alt="" className="size-full object-cover" />
        : fields.icon
          ? <span style={{ fontSize: size * 0.5, lineHeight: 1 }}>{fields.icon}</span>
          : (fields.name || fields.slug || '·').slice(0, 2)}
    </span>
  );
}

/** The workspace a project's tag names (the workspace's name, or its slug), case aside. */
export function workspaceOfTag(tag: string, workspaces: readonly ProjectWorkspace[]): ProjectWorkspace | null {
  const wanted = tag.trim().toLowerCase();
  if (!wanted) return null;
  return workspaces.find((w) => w.name.toLowerCase() === wanted || w.slug.toLowerCase() === wanted) ?? null;
}

type Lane = { busy: boolean; queued: string | null; refused: string | null };

/**
 * The saving of an edited project's fields: what is shown, what is known to be
 * stored, and one lane per field. `commit` writes a field now; `type` changes
 * it and writes it after the typing pauses. A pause still pending when the
 * form goes away is written then.
 */
function useFieldSaver(record: ProjectEditFields | null, update: ((patch: Partial<Omit<ProjectEditFields, 'slug'>>) => Promise<ProjectWriteResult>) | null) {
  const [values, setValues] = useState<ProjectEditFields>(record ?? EMPTY_FIELDS);
  const [errors, setErrors] = useState<Partial<Record<ProjectField, string>>>({});
  const stored = useRef<ProjectEditFields>(record ?? EMPTY_FIELDS);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const lanes = useRef(new Map<SavedField, Lane>());
  const timers = useRef(new Map<SavedField, ReturnType<typeof setTimeout>>());
  const updateRef = useRef(update);
  updateRef.current = update;

  const lane = (field: SavedField): Lane => {
    let found = lanes.current.get(field);
    if (!found) {
      found = { busy: false, queued: null, refused: null };
      lanes.current.set(field, found);
    }
    return found;
  };

  // The record arrives after the first paint, and after each write: a field
  // left as it was stored follows it; one being typed in keeps what is typed.
  useEffect(() => {
    if (!record) return;
    const before = stored.current;
    const next = { ...before };
    for (const key of Object.keys(next) as ProjectField[]) {
      if (key === 'slug' || !lanes.current.get(key)?.busy) next[key] = record[key];
    }
    stored.current = next;
    setValues((current) => {
      const shown = { ...current };
      for (const key of Object.keys(shown) as ProjectField[]) {
        if (current[key] === before[key] && (key === 'slug' || !lanes.current.get(key)?.busy)) shown[key] = record[key];
      }
      return shown;
    });
  }, [record]);

  const commit = useCallback(async (field: SavedField, value: string): Promise<void> => {
    const pending = timers.current.get(field);
    if (pending !== undefined) {
      clearTimeout(pending);
      timers.current.delete(field);
    }
    const own = lane(field);
    if (own.busy) {
      own.queued = value;
      return;
    }
    // An empty colour is "auto": unchanged when the stored one is already the colour drawn from the name.
    const unchanged = value.trim() === stored.current[field].trim()
      || (field === 'color' && !value.trim() && isAutoColor(stored.current));
    if (unchanged) {
      own.refused = null;
      setErrors((before) => (before[field] ? { ...before, [field]: undefined } : before));
      return;
    }
    // Refused already, and its error is under the field: sending it again would only be refused again.
    if (own.refused === value) return;
    // An emptied working directory is a path being replaced, not one to drop: the
    // project's agents, index and worktrees hang off it. Leaving the field puts it back.
    if (field === 'cwd' && !value.trim()) return;
    const write = updateRef.current;
    if (!write) return;
    own.busy = true;
    const result = await write({ [field]: value });
    own.busy = false;
    if (result.ok) {
      own.refused = null;
      stored.current = { ...stored.current, [field]: result.fields[field] };
      setErrors((before) => (before[field] ? { ...before, [field]: undefined } : before));
      // The colour put back on auto is the one the daemon drew. A text keeps
      // what is typed: trimming it under the caret would eat a space being typed.
      if (field === 'color') setValues((current) => (current.color === value ? { ...current, color: result.fields.color } : current));
    } else {
      own.refused = value;
      setErrors((before) => ({ ...before, [result.field && result.field !== 'slug' ? result.field : field]: result.error }));
    }
    const queued = own.queued;
    own.queued = null;
    if (queued !== null) await commit(field, queued);
  }, []);

  const type = useCallback((field: SavedField, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
    const pending = timers.current.get(field);
    if (pending !== undefined) clearTimeout(pending);
    timers.current.set(field, setTimeout(() => {
      timers.current.delete(field);
      void commit(field, value);
    }, SAVE_PAUSE_MS));
  }, [commit]);

  const choose = useCallback((field: SavedField, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
    void commit(field, value);
  }, [commit]);

  // The panel closes with a pause still running: what was typed is written all the same.
  useEffect(() => () => {
    for (const [field, timer] of timers.current) {
      clearTimeout(timer);
      void commit(field, valuesRef.current[field]);
    }
    timers.current.clear();
  }, [commit]);

  /** Puts a field back on its stored value (an emptied working directory, left). */
  const restore = useCallback((field: SavedField) => {
    setValues((current) => ({ ...current, [field]: stored.current[field] }));
  }, []);

  return { values, errors, commit, type, choose, restore };
}

/** The Project section: the form, saving each field. */
export function ProjectFormSection({ project, data }: ProjectSectionProps): ReactElement {
  const host = useProjectEditDialog();
  const saver = useFieldSaver(project, host?.update ?? null);
  const unread = project === null;
  const { values, errors } = saver;

  return (
    <PanelBlock title={t('projectPanel.section.project')}>
      <ProjectForm
        values={values}
        errors={errors}
        workspaces={data.workspaces}
        creating={false}
        disabled={unread || host?.busy === 'delete'}
        onType={(field, value) => { if (field !== 'slug') saver.type(field, value); }}
        onLeave={(field, value) => {
          if (field === 'slug') return;
          if (field === 'cwd' && !value.trim()) saver.restore('cwd');
          else void saver.commit(field, value);
        }}
        onChoose={(field, value) => { if (field !== 'slug') saver.choose(field, value); }}
      />
    </PanelBlock>
  );
}

/** A creation: the same form, empty, kept in its draft until Create. The panel holds the draft: its head paints it. */
export function ProjectCreateForm({ draft, onDraft, workspaces, footer }: {
  draft: ProjectEditFields;
  onDraft: (next: (before: ProjectEditFields) => ProjectEditFields) => void;
  workspaces: readonly ProjectWorkspace[];
  /** The panel's Cancel, beside Create. */
  footer: ReactNode;
}): ReactElement {
  const host = useProjectEditDialog();
  const [errors, setErrors] = useState<Partial<Record<ProjectField, string>>>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  // The slug follows the name until it is typed by hand.
  const slugTouched = useRef(false);
  const busy = host?.busy === 'save';

  const set = (field: ProjectField, value: string) => {
    onDraft((before) => {
      if (field === 'name' && !slugTouched.current) return { ...before, name: value, slug: slugify(value) };
      return { ...before, [field]: value };
    });
    if (field === 'slug') slugTouched.current = true;
    // A field changed after a refusal: its error no longer says anything about what is typed.
    setErrors((before) => (before[field] ? { ...before, [field]: undefined } : before));
  };

  const create = async () => {
    if (!host || busy) return;
    setRefusal(null);
    const result = await host.save(draft);
    if (result.ok) return;
    if (result.field) setErrors((before) => ({ ...before, [result.field as ProjectField]: result.error }));
    else setRefusal(result.error);
  };

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1">
        <ProjectForm
          values={draft}
          errors={errors}
          workspaces={workspaces}
          creating
          disabled={busy}
          onType={set}
          onLeave={() => undefined}
          onChoose={set}
          onSubmit={() => void create()}
        />
        {refusal && <p role="alert" className={cn('mt-2 text-xs', BROKEN_TEXT)}>{refusal}</p>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 px-4 pb-4 pt-2">
        {footer}
        <Button type="button" onClick={() => void create()} disabled={busy} data-project-create="">
          {busy ? t('projectPanel.creating') : t('projectPanel.create')}
        </Button>
      </div>
    </>
  );
}

/** A field: its short label above it, its refusal under it. */
function Field({ field, label, error, htmlFor, aside, children, className }: {
  field: ProjectField;
  label: string;
  error: string | undefined;
  htmlFor?: string;
  /** Beside the label, muted: a fixed slug's word. */
  aside?: string;
  children: ReactNode;
  className?: string;
}): ReactElement {
  const errorId = `project-field-${field}-error`;
  return (
    <div data-project-field={field} className={cn('flex min-w-0 flex-col gap-1', className)}>
      <div className="flex min-w-0 items-baseline gap-1.5">
        <Label htmlFor={htmlFor} className="truncate text-xs font-medium text-muted-foreground">{label}</Label>
        {aside && <span className="truncate text-[11px] text-muted-foreground/70">{aside}</span>}
      </div>
      {children}
      {error && <p id={errorId} role="alert" data-project-field-error={field} className={cn('text-xs', BROKEN_TEXT)}>{error}</p>}
    </div>
  );
}

/** The inputs of the form sit on the card's raised surface. */
const CONTROL = 'h-8 bg-background text-[13px] md:text-[13px]';

/** Every field of a project, open, on one card. */
function ProjectForm({ values, errors, workspaces, creating, disabled, onType, onLeave, onChoose, onSubmit }: {
  values: ProjectEditFields;
  errors: Partial<Record<ProjectField, string>>;
  workspaces: readonly ProjectWorkspace[];
  creating: boolean;
  disabled: boolean;
  /** A key typed in a text field. */
  onType: (field: ProjectField, value: string) => void;
  /** A text field left (blur, Enter): saved now rather than after the pause. */
  onLeave: (field: ProjectField, value: string) => void;
  /** A choice made (workspace, Auto, logo, folder): saved at once. */
  onChoose: (field: ProjectField, value: string) => void;
  /** Enter in a field of a creation. */
  onSubmit?: () => void;
}): ReactElement {
  const [browsing, setBrowsing] = useState(false);
  // The working directory lives on the active machine: its daemon lists the
  // folders when the OS dialog of this computer would be the wrong disk (TIM-0136).
  const directoryPicker = useDirectoryPicker();

  const text = (field: ProjectField) => ({
    id: `project-field-${field}-input`,
    value: values[field],
    disabled,
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `project-field-${field}-error` : undefined,
    onChange: (event: { target: { value: string } }) => onType(field, event.target.value),
    onBlur: (event: { target: { value: string } }) => onLeave(field, event.target.value),
  });
  const enter = (field: ProjectField) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (onSubmit) onSubmit();
    else onLeave(field, event.currentTarget.value);
  };

  async function browse() {
    setBrowsing(true);
    try {
      const picked = await directoryPicker.pick(values.cwd);
      if (picked.status === 'chosen') onChoose('cwd', picked.path);
      else reportDirectoryPick(picked);
    } finally {
      setBrowsing(false);
    }
  }

  const tagged = workspaceOfTag(values.workspace, workspaces);
  // A tag no workspace holds (written before the workspaces existed) stays offered as it is, never dropped.
  const orphan = values.workspace.trim() && !tagged ? values.workspace.trim() : null;
  const workspaceValue = tagged ? tagged.slug : orphan ? `:tag:${orphan}` : NO_WORKSPACE;
  const auto = isAutoColor(values);

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-panel p-3" data-project-form={creating ? 'create' : 'edit'}>
      <Field field="icon" label={t('projectsPage.logo')} error={errors.icon}>
        <LogoField
          value={values.icon}
          onChange={(icon) => onChoose('icon', icon)}
          accent={shownColor(values)}
          fallback={(values.name || values.slug || '·').slice(0, 2).toUpperCase()}
          disabled={disabled}
          withValueInput={false}
          size={44}
          compact
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field field="name" label={t('projectsPage.name')} error={errors.name} htmlFor="project-field-name-input">
          <Input {...text('name')} onKeyDown={enter('name')} placeholder={t('projectsPage.namePlaceholder')} className={CONTROL} />
        </Field>
        <Field
          field="slug"
          label={t('projectsPage.slug')}
          error={errors.slug}
          htmlFor="project-field-slug-input"
          aside={creating ? undefined : t('projectPanel.slugFixed')}
        >
          <Input
            {...text('slug')}
            onKeyDown={enter('slug')}
            readOnly={!creating}
            disabled={disabled || !creating}
            placeholder={t('projectsPage.slugPlaceholder')}
            className={CONTROL}
          />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field field="color" label={t('projectsPage.color')} error={errors.color} htmlFor="project-field-color-input">
          <div className="flex min-w-0 items-center gap-1.5">
            <input
              type="color"
              aria-label={t('projectsPage.color')}
              value={shownColor(values)}
              onChange={(e) => onType('color', e.target.value)}
              onBlur={(e) => onLeave('color', e.target.value)}
              className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-input bg-background p-0.5"
              disabled={disabled}
            />
            <Input
              {...text('color')}
              value={auto ? '' : values.color}
              onKeyDown={enter('color')}
              placeholder={t('projectPanel.colorAuto')}
              /* code-font: hex colour value */ className={cn(CONTROL, 'min-w-0 font-mono')}
            />
            <Button
              type="button"
              size="sm"
              variant={auto ? 'secondary' : 'ghost'}
              className="h-8 shrink-0 px-2 text-xs"
              disabled={disabled || auto}
              aria-pressed={auto}
              title={t('projectsPage.autoColor')}
              onClick={() => onChoose('color', '')}
              data-project-color-auto=""
            >
              {t('projectPanel.auto')}
            </Button>
          </div>
        </Field>
        <Field field="workspace" label={t('projectsPage.workspace')} error={errors.workspace}>
          <Select
            value={workspaceValue}
            disabled={disabled}
            onValueChange={(value) => {
              if (value === NO_WORKSPACE) onChoose('workspace', '');
              else if (value.startsWith(':tag:')) onChoose('workspace', value.slice(':tag:'.length));
              else onChoose('workspace', workspaces.find((w) => w.slug === value)?.name ?? '');
            }}
          >
            <SelectTrigger aria-label={t('projectsPage.workspace')} className={cn(CONTROL, 'px-2.5')} data-project-workspace-select="">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {workspaces.map((w) => (
                <SelectItem key={w.slug} value={w.slug} data-project-workspace-option={w.slug}>
                  <WorkspaceChoice color={w.color || 'hsl(var(--primary))'} logo={w.logo} name={w.name} />
                </SelectItem>
              ))}
              {orphan && (
                <SelectItem value={`:tag:${orphan}`} data-project-workspace-option={`:tag:${orphan}`}>
                  <WorkspaceChoice color="hsl(var(--primary))" name={orphan} />
                </SelectItem>
              )}
              <SelectItem value={NO_WORKSPACE} data-project-workspace-option={NO_WORKSPACE}>
                <WorkspaceChoice color={null} name={t('projectPanel.noWorkspaceChoice')} />
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <Field field="cwd" label={t('projectsPage.workingDirectory')} error={errors.cwd} htmlFor="project-field-cwd-input">
        <div className="flex gap-1.5">
          <Input
            {...text('cwd')}
            onKeyDown={enter('cwd')}
            placeholder={t('projectsPage.cwdPlaceholder')}
            /* code-font: file path */ className={cn(CONTROL, 'min-w-0 font-mono text-xs md:text-xs')}
          />
          <IconAction label={t('setupPage.browse')} disabled={disabled || browsing} onClick={() => void browse()} className="size-8">
            <FolderOpen aria-hidden />
          </IconAction>
          {directoryPicker.dialog}
        </div>
      </Field>
      {!creating && (
        <Field field="status" label={t('projectPanel.archived')} error={errors.status} htmlFor="project-field-status-input" aside={t('projectPanel.archivedHint')}>
          <Switch
            id="project-field-status-input"
            checked={values.status.trim().toLowerCase() === 'archived'}
            disabled={disabled}
            onCheckedChange={(checked) => onChoose('status', checked ? 'archived' : 'active')}
            data-project-status-switch=""
          />
        </Field>
      )}
      <Field field="speech" label={t('projectPanel.description')} error={errors.speech} htmlFor="project-field-speech-input">
        <Textarea
          {...text('speech')}
          placeholder={t('projectsForm.speechPlaceholder')}
          rows={3}
          className="min-h-0 resize-y bg-background text-[13px] md:text-[13px]"
        />
      </Field>
    </div>
  );
}

/** A workspace in the menu: its colour, then its name; "none" has a hollow mark. */
function WorkspaceChoice({ color, logo, name }: { color: string | null; logo?: string | null; name: string }): ReactElement {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {logo ? <WorkspaceLogo src={logo} className="size-4" /> : <span
        aria-hidden
        className={cn('size-2 shrink-0 rounded-full', color === null && 'border border-muted-foreground/60')}
        style={color ? { background: color } : undefined}
      />}
      <span className="truncate">{name}</span>
    </span>
  );
}
