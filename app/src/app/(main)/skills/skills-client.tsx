'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Ban, Lock, ScrollText, SquareSlash } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { prepareSkillWrite } from '@/lib/skill-save';
import { onSkillsChanged, openSkillIsland } from '@/lib/skill-island-content';
import { dedupeSkills, skillRowKey, type Skill, type SkillSource } from '@/lib/skill-sources';
import { formatRelativeTime } from '@/lib/intl';
import { PageTocLayout } from '@/components/page-toc/page-toc';
import { skillReachesMissions } from '@/lib/skill-import';
import { BRAND } from '@/lib/brand';

/** Sections displayed in order: the key of their label and of its hint. */
const SECTIONS: { source: SkillSource; key: string }[] = [
  { source: 'timon', key: 'sectionTimon' },
  { source: 'claude-user', key: 'sectionUser' },
  { source: 'project', key: 'sectionProject' },
  { source: 'plugin', key: 'sectionPlugin' },
];

/** The tile of a skill takes its source's colour: the section it sits in, at a glance. */
const SKILL_SOURCE_TILE: Record<SkillSource, string> = {
  timon: 'bg-primary/15 text-primary',
  'claude-user': 'bg-sky-500/15 text-sky-500',
  project: 'bg-emerald-500/15 text-emerald-500',
  plugin: 'bg-amber-500/15 text-amber-500',
};

const NEW_SKILL_PATH = '~/.timon/skills/<id>/SKILL.md';

/**
 * The skills catalog. A skill opens in the island workspace
 * (`components/skills/skill-island.tsx`), previewed, with the shared editor
 * one click away; this list only shows them and creates a new one. The Skills
 * space of the Plugins area searches and counts them.
 */
export function SkillsClient({ openNew = false, only }: {
  /** Opens the new-skill form (`?new=1`). */
  openNew?: boolean;
  /** The skills this view lists; all of them when absent. */
  only?: (skill: Skill) => boolean;
}) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!openNew) return;
    setCreating(true);
    // Asked once: a reload must not open the form again.
    const url = new URL(window.location.href);
    url.searchParams.delete('new');
    window.history.replaceState(null, '', url.toString());
  }, [openNew]);

  const fetchSkills = useCallback(async () => {
    try {
      const r = await fetch('/api/ui/skills', { cache: 'no-store' });
      const j = r.ok ? await r.json() : { skills: [] };
      setSkills(dedupeSkills(j.skills || []));
    } catch {
      setSkills([]);
    }
  }, []);

  useEffect(() => {
    void fetchSkills();
    return onSkillsChanged(() => { void fetchSkills(); });
  }, [fetchSkills]);

  const visible = only ? skills.filter(only) : skills;
  const grouped = SECTIONS.map((sec) => ({ ...sec, items: visible.filter((s) => s.source === sec.source) }))
    .filter((sec) => sec.items.length > 0);

  const brand = { brand: BRAND.displayName };

  return (
    <>
      {grouped.length ? (
        <PageTocLayout>
          <div className="mt-6 flex flex-col gap-6">
            {grouped.map((sec) => {
              const label = t(`skillsPage.${sec.key}`, brand);
              return (
                <section key={sec.source} aria-labelledby={`skills-${sec.source}`}>
                  <h2
                    id={`skills-${sec.source}`}
                    data-toc={label}
                    data-toc-count={sec.items.length}
                    className="m-0 text-[13px] font-semibold"
                  >
                    {label} <span className="ml-1 font-normal tabular-nums text-muted-foreground">{sec.items.length}</span>
                  </h2>
                  <p className="m-0 mb-1.5 mt-0.5 text-[12px] text-muted-foreground">{t(`skillsPage.${sec.key}Hint`, brand)}</p>
                  <div className="grid grid-cols-1 gap-x-8 gap-y-0.5 xl:grid-cols-2">
                    {sec.items.map((s) => <SkillRow key={skillRowKey(s)} skill={s} />)}
                  </div>
                </section>
              );
            })}
          </div>
        </PageTocLayout>
      ) : (
        <p className="m-0 mt-4 text-[13px] text-muted-foreground">
          {only ? t('pluginsArea.skills.noneHere') : t('pluginsArea.skills.none', { path: NEW_SKILL_PATH })}
        </p>
      )}

      <NewSkillDialog
        open={creating}
        onOpenChange={setCreating}
        taken={(id) => skills.some((s) => s.source === 'timon' && s.id === id)}
        onCreated={(id) => {
          setCreating(false);
          void fetchSkills();
          openSkillIsland(id, 'edit');
        }}
      />
    </>
  );
}

/** One skill: its tile, name and description, and when it last changed; it opens previewed in the island. */
function SkillRow({ skill: s }: { skill: Skill }) {
  const command = s.format === 'claude-cmd';
  const Icon = command ? SquareSlash : ScrollText;
  // A masked entry opens its own file, not the one masking it.
  const open = () => openSkillIsland(s.id, 'preview', s.shadowed ? { source: s.source, format: s.format } : undefined);
  return (
    <article
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
      className={cn(
        'flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        s.shadowed && 'opacity-55',
      )}
    >
      <span
        title={t(command ? 'skillIsland.command' : 'skillIsland.skill')}
        className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-[10px]', SKILL_SOURCE_TILE[s.source])}
      >
        <Icon className="size-[18px]" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13.5px] font-medium">/{s.id}</span>
          {!s.editable && <Lock className="size-3 shrink-0 text-muted-foreground/60" aria-label={t('skillsPage.readOnly')} />}
          {!skillReachesMissions(s.source) && (
            <span title={t('skillMission.unavailableHint', { brand: BRAND.displayName })} className="inline-flex shrink-0">
              <Ban className="size-3 text-muted-foreground/60" aria-hidden />
              <span className="sr-only">{t('skillMission.unavailable')}</span>
            </span>
          )}
        </div>
        <div className="truncate text-[12.5px] text-muted-foreground">{s.description || s.title || s.id}</div>
      </div>
      <span className="shrink-0 px-2 text-[12px] tabular-nums text-muted-foreground">
        {s.shadowed ? t('skillsPage.shadowed') : formatRelativeTime(s.updated_at)}
      </span>
    </article>
  );
}

/**
 * Names the new skill, writes it from a template, and hands it to the island
 * in the editor. The island reads an existing file by its id (its params must
 * still mean something after a reload), so the file exists before it opens.
 */
function NewSkillDialog({ open, onOpenChange, taken, onCreated }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taken: (id: string) => boolean;
  onCreated: (id: string) => void;
}) {
  const [id, setId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const brand = { brand: BRAND.displayName };

  useEffect(() => {
    if (!open) return;
    setId('');
    setError('');
    const timer = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [open]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const trimmed = id.trim();
    const prepared = prepareSkillWrite({ id: trimmed, content: t('skillsPage.template', { id: trimmed }) });
    if (!prepared.ok) {
      setError(t('skillForm.idError'));
      return;
    }
    if (taken(trimmed)) {
      setError(t('skillsPage.exists', brand));
      return;
    }
    setError('');
    setBusy(true);
    try {
      const r = await fetch('/api/ui/skills', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(prepared.payload),
      });
      if (!r.ok) {
        setError(t(r.status === 401 ? 'skillForm.unauthorized' : r.status === 403 ? 'skillForm.forbidden' : 'skillForm.failed'));
        return;
      }
      onCreated(trimmed);
    } catch {
      setError(t('skillForm.network'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[440px]">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('skillsPage.createTitle', brand)}</DialogTitle>
            <DialogDescription>{t('skillsPage.createHint', { path: NEW_SKILL_PATH })}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Input
              ref={inputRef}
              aria-label={t('skillForm.idLabel')}
              aria-invalid={!!error}
              aria-describedby={error ? 'new-skill-error' : undefined}
              value={id}
              onChange={(e) => setId(e.target.value)}
              // i18n-exempt: identifier format
              placeholder="skill-id"
              autoComplete="off"
              spellCheck={false}
            />
            {error && <p id="new-skill-error" role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('skillsPage.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('skillsPage.creating') : t('skillsPage.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
