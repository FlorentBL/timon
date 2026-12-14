'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { createPole, deletePole, updatePole } from './hierarchy-actions';
import type { PoleRecord } from './agents-client';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { useAgentLabels } from '@/lib/agent-label';

/** Offered when the user ticks a colour on; a pole starts without one and
 *  then follows the theme's accent. */
const DEFAULT_COLOR = '#5b8def';

/** Create a pole, or edit one (name, colour, lead agent, deletion). */
export function PoleDialog({ pole, agents, mode, onClose, onSaved }: {
  /** The pole to edit; absent = create a new one. */
  pole?: PoleRecord | null;
  agents: readonly string[];
  mode?: 'create-workspace' | 'rename-workspace' | 'color-workspace';
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(pole?.name ?? '');
  const [color, setColor] = useState<string | null>(pole?.color ?? null);
  const [lead, setLead] = useState(pole?.lead_agent ?? '');
  const labelOf = useAgentLabels();
  const [busy, setBusy] = useState(false);
  const rename = mode === 'rename-workspace';
  const recolor = mode === 'color-workspace';
  const title = rename ? 'agentsViews.renameWorkspace'
    : recolor ? 'agentsViews.colorWorkspace'
    : mode ? 'agentsViews.createWorkspace'
    : pole ? 'agentsPage.editPoleNamed' : 'agentsPage.newPole';

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if ((!trimmed && !recolor) || busy) return;
    setBusy(true);
    const input = { name: trimmed, color, lead_agent: lead || null };
    const error = pole
      ? await updatePole(pole.slug, rename ? { name: trimmed } : recolor ? { color } : input)
      : await createPole(input);
    setBusy(false);
    if (error) {
      toast.error(t('agentsPage.actionFailed', { error }));
      return;
    }
    const success = mode
      ? (pole ? 'agentsViews.workspaceSaved' : 'agentsViews.workspaceCreated')
      : (pole ? 'agentsPage.poleSaved' : 'agentsPage.poleCreated');
    toast.success(t(success, { name: trimmed }));
    onSaved();
    onClose();
  }

  async function remove() {
    if (!pole || busy) return;
    if (!(await confirmAction({ title: t('agentsPage.poleDeleteConfirm', { name: pole.name }), confirmLabel: t('confirmDialog.delete'), destructive: true }))) return;
    setBusy(true);
    const error = await deletePole(pole.slug);
    setBusy(false);
    if (error) {
      toast.error(t('agentsPage.actionFailed', { error }));
      return;
    }
    toast.success(t('agentsPage.poleDeleted', { name: pole.name }));
    onSaved();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* minmax(0,1fr): the dialog's implicit grid column is `auto`, which grows
          to the widest row's min-content. A footer of three unbreakable
          buttons in French was 12px wider than the box, and every full-width
          field followed it past the right padding. The primitive's max-w-lg
          (no max-w-md) keeps those three buttons on one row in French. */}
      <DialogContent className="grid-cols-[minmax(0,1fr)]">
        <DialogTitle className="[overflow-wrap:anywhere]">{t(title, { name: pole?.name ?? '' })}</DialogTitle>
        <form onSubmit={submit} className="flex flex-col gap-4">
          {!recolor && <label className="flex flex-col gap-1.5 text-[12px] font-medium">
            {t('agentsPage.poleName')}
            <Input autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          </label>}
          {!rename && <div className="flex flex-col gap-1.5 text-[12px] font-medium">
            {t('agentsPage.poleColor')}
            <div className="flex items-center gap-3">
              <input
                type="color"
                autoFocus={recolor && color !== null}
                aria-label={t('agentsPage.poleColor')}
                value={color ?? DEFAULT_COLOR}
                disabled={color === null}
                onChange={(e) => setColor(e.target.value)}
                className="h-8 w-12 cursor-pointer rounded border border-border bg-transparent disabled:opacity-40"
              />
              <label className="flex items-center gap-1.5 font-normal text-muted-foreground">
                <input type="checkbox" autoFocus={recolor && color === null} checked={color === null} onChange={(e) => setColor(e.target.checked ? null : DEFAULT_COLOR)} />
                {t('agentsPage.poleNoColor')}
              </label>
            </div>
          </div>}
          {!rename && !recolor && <label className="flex flex-col gap-1.5 text-[12px] font-medium">
            {t('agentsPage.poleLead')}
            <select
              value={lead}
              onChange={(e) => setLead(e.target.value)}
              className="h-9 rounded-md border border-input bg-card px-2 text-[13px] font-normal [@media_(pointer:coarse)]:text-[16px]"
            >
              <option value="">{t('agentsPage.poleNoLead')}</option>
              {agents.map((a) => <option key={a} value={a}>{labelOf(a)}</option>)}
            </select>
          </label>}
          {/* Wraps rather than overflows: Spanish or Portuguese labels do not
              fit on one row. sm:space-x-0 drops the primitive's margin, which
              stacked on the gap and would indent a wrapped row. */}
          <DialogFooter className="gap-2 sm:flex-wrap sm:justify-between sm:space-x-0">
            {pole && !mode ? (
              <Button type="button" variant="outline" className="text-destructive" disabled={busy} onClick={remove}>
                {t('agentsPage.poleDelete')}
              </Button>
            ) : <span />}
            <div className="flex flex-wrap justify-end gap-2 sm:ml-auto">
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t('agentsPage.cancel')}</Button>
              <Button type="submit" disabled={busy || (!recolor && !name.trim())}>
                {t(pole ? 'agentsPage.poleSave' : mode ? 'agentsViews.createWorkspace' : 'agentsPage.poleCreate')}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
