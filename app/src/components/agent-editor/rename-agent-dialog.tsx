'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { checkAgentDisplayName } from '@/lib/agent-display-name-rule';
import { useAgentLabel } from '@/lib/agent-label';
import { saveAgentDisplayName } from '@/lib/agent-rename';
import { t } from '@/lib/i18n';

/**
 * The quick rename of an agent's menu. It edits the name people read: free
 * text, any script, spaces and emoji. The identifier (the agent's folder, what
 * messages and tasks address) does not change here: that is the "Technical
 * identifier" field of the full editor, with its own rule.
 */
export function RenameAgentDialog({ agent, onClose }: { agent: string; onClose: () => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const shown = useAgentLabel(agent);
  // What the agent shows when the dialog opens: the list may answer after the first paint.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = draft ?? shown;
  const check = checkAgentDisplayName(value);
  // An empty field, or the identifier itself, gives the agent its identifier back.
  const next = check.ok ? (check.value === agent ? null : check.value) : undefined;
  const unchanged = next !== undefined && (next ?? agent) === shown;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || unchanged) return;
    if (!check.ok) {
      setError(t('apiErrors.agent_display_name_refused', { reason: check.reason }));
      input.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await saveAgentDisplayName(agent, next ?? null);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('apiErrors.unknown'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="w-[calc(100%-2rem)] max-w-sm rounded-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
          input.current?.select();
        }}
      >
        <DialogTitle>{t('agentsPage.renameTitle')}</DialogTitle>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4" aria-busy={saving}>
          <div className="grid gap-2">
            <Label htmlFor={id}>{t('agentsPage.displayName')}</Label>
            <Input
              ref={input}
              id={id}
              value={value}
              onChange={(event) => { setDraft(event.target.value); setError(null); }}
              autoComplete="off"
              readOnly={saving}
              aria-invalid={!!error}
              aria-describedby={error ? `${id}-error ${id}-identifier` : `${id}-identifier`}
            />
            {error && <p id={`${id}-error`} role="alert" className="break-words text-sm text-destructive">{error}</p>}
            <p id={`${id}-identifier`} data-rename-identifier className="break-all text-xs text-muted-foreground">
              {t('agentsPage.identifierLine', { id: agent })}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t('agentsPage.cancel')}</Button>
            <Button type="submit" disabled={saving || unchanged}>
              {saving ? t('agentsPage.renaming') : t('agentsPage.renameConfirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
