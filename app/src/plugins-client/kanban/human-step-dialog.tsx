'use client';

/** The form of one person's step on its own, over the board. */
import type { ReactElement } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import type { HumanStepView } from './human-step-api';
import { HumanStepSection } from './human-step-section';

export function HumanStepDialog({ stepId, step, onClose, onAnswered }: {
  stepId: string;
  /** The step as the viewer's list names it, when it does. */
  step: HumanStepView | null;
  onClose: () => void;
  /** The step no longer waits: the board reads again. */
  onAnswered: () => void;
}): ReactElement {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogTitle className="pr-6 text-sm">{step?.root_title ?? step?.task_title ?? t('kanbanPipelines.humanInbox.dialogTitle')}</DialogTitle>
        <DialogDescription className="sr-only">{t('kanbanPipelines.humanInbox.dialogTitle')}</DialogDescription>
        {/* Opened from a link before the list answers, the step is known by its
            id alone: its form names it once read. */}
        <HumanStepSection
          key={stepId}
          awaiting={{ id: stepId, step_id: step?.step_id ?? '', deadline_at: step?.deadline_at ?? null, can_answer: true }}
          onClosed={() => {
            onClose();
            onAnswered();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
