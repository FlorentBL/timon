'use client';

/**
 * Names the new skill, writes it from a template, and hands it to the island
 * in the editor. The island reads an existing file by its id (its params must
 * still mean something after a reload), so the file exists before it opens.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { prepareSkillWrite } from '@/lib/skill-save';

export const NEW_SKILL_PATH = '~/.timon/skills/<id>/SKILL.md';

export function NewSkillDialog({ open, onOpenChange, onCloseAutoFocus, taken, onCreated }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where focus goes when the form closes: it has no trigger of its own (`useReturnFocus`). */
  onCloseAutoFocus?: (event: Event) => void;
  taken: (id: string) => boolean;
  onCreated: (id: string) => void;
}): ReactElement {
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
      <DialogContent className="max-w-[440px]" onCloseAutoFocus={onCloseAutoFocus}>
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
