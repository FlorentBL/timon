'use client';

/**
 * Shown in the editor of a task that is a person's step waiting for its
 * answer: whoever may answer it (its assignee, or an administrator, as the
 * daemon says with `can_answer`) reads the step's instructions and fills in
 * the form its output contract makes; anyone else reads that it waits for a
 * person. The answer goes through the session-only routes: an agent's token
 * is refused there whatever this screen shows.
 */
import { useEffect, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { UserRound } from 'lucide-react';
import { ClampedText } from '@/components/clamped-text';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { formatDateTime } from '@/lib/intl';
import { closeHumanStep, readHumanStep, type AwaitingPerson, type HumanStepView, type PreviousClosing } from './human-step-api';
import { formOutput, type HumanFormValues } from './human-step-form-model';
import { HumanStepForm } from './human-step-form';

/** The field a refusal is about: the first part of its path that names one. */
function fieldOf(path: readonly (string | number)[], fields: Readonly<Record<string, unknown>>): string | null {
  for (const part of path) if (typeof part === 'string' && Object.prototype.hasOwnProperty.call(fields, part)) return part;
  return null;
}

/** A closing comment of the chain, folded, so the person judges without looking for it. */
function PreviousBlock({ kind, label, closing }: { kind: 'code' | 'review'; label: string; closing: PreviousClosing }): ReactElement {
  return (
    <div data-human-previous={kind} className="flex flex-col gap-0.5">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <ClampedText
        text={closing.comment}
        clampClass="line-clamp-3"
        likelyOverflows={closing.comment.split('\n').length > 3 || closing.comment.length > 220}
        boxClassName="rounded-md bg-card/70 px-2.5 py-2"
        className="m-0 whitespace-pre-wrap break-words text-[12.5px]"
        expandedClassName="max-h-60 overflow-y-auto"
      />
      {kind === 'code' && closing.task_id && (
        <Link href={`/kanban?task=${encodeURIComponent(closing.task_id)}`} className="self-start text-xs text-primary hover:underline">
          {t('kanbanPipelines.humanForm.openCodeTask')}
        </Link>
      )}
    </div>
  );
}

export function HumanStepSection({ awaiting, onClosed }: { awaiting: AwaitingPerson; onClosed: () => void }): ReactElement {
  const [step, setStep] = useState<HumanStepView | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [values, setValues] = useState<HumanFormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!awaiting.can_answer) return;
    let live = true;
    void readHumanStep(awaiting.id).then((read) => {
      if (!live) return;
      if (read.ok) setStep(read.step);
      else setReadError(read.error);
    });
    return () => { live = false; };
  }, [awaiting.id, awaiting.can_answer]);

  // What the step itself says once read: a dialog opened from a link knows
  // only its id before that.
  const stepName = step?.step_id ?? awaiting.step_id;
  const deadlineAt = step ? step.deadline_at : awaiting.deadline_at;
  const deadline = deadlineAt !== null
    ? <p className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.humanForm.deadline', { date: formatDateTime(deadlineAt, { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
    : null;

  if (!awaiting.can_answer) {
    return (
      <div data-human-step={awaiting.id} className="space-y-1 rounded-lg bg-warning/10 p-3">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <UserRound className="size-3.5" aria-hidden />
          {t('kanbanPipelines.humanForm.waitingForSomeone', { step: awaiting.step_id })}
        </div>
        <p className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.humanForm.notYours')}</p>
        {deadline}
      </div>
    );
  }

  async function submit() {
    if (!step || busy) return;
    const { output, missing, invalid } = formOutput(step.fields, values);
    const local: Record<string, string> = {};
    for (const name of missing) local[name] = t('kanbanPipelines.humanForm.required');
    for (const name of invalid) local[name] = t('kanbanPipelines.humanForm.notANumber');
    setErrors(local);
    setFormError(null);
    if (missing.length || invalid.length) return;
    setBusy(true);
    const closed = await closeHumanStep(step.id, output);
    setBusy(false);
    if (closed.ok) {
      toast.success(t('kanbanPipelines.humanForm.sent'));
      onClosed();
      return;
    }
    if (closed.closed) {
      toast.error(t('kanbanPipelines.humanForm.noLongerWaits'));
      onClosed();
      return;
    }
    // The daemon's words, on the field they name; the rest under the form.
    const byField: Record<string, string> = {};
    const loose: string[] = [];
    for (const issue of closed.issues) {
      const name = fieldOf(issue.path, step.fields);
      if (name) byField[name] = issue.message;
      else loose.push(issue.message);
    }
    setErrors(byField);
    setFormError(loose.length ? loose.join(' ') : closed.issues.length ? null : closed.error);
  }

  return (
    <div data-human-step={awaiting.id} className="space-y-3 rounded-lg bg-warning/10 p-3">
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <UserRound className="size-3.5" aria-hidden />
          {stepName ? t('kanbanPipelines.humanForm.title', { step: stepName }) : t('kanbanPipelines.humanInbox.dialogTitle')}
        </div>
        <p className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.humanForm.hint')}</p>
        {deadline}
      </div>
      {readError && <p role="alert" className="m-0 text-[12px] text-destructive">{readError}</p>}
      {!step && !readError && <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.humanForm.loading')}</p>}
      {step && (
        <>
          {step.instructions && (
            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.humanForm.instructions')}</div>
              <p data-human-instructions className="m-0 whitespace-pre-wrap rounded-md bg-card/70 px-2.5 py-2 text-[12.5px]">{step.instructions}</p>
            </div>
          )}
          {step.previous?.code && (
            <PreviousBlock kind="code" label={t('kanbanPipelines.humanForm.previousCode')} closing={step.previous.code} />
          )}
          {step.previous?.review && (
            <PreviousBlock kind="review" label={t('kanbanPipelines.humanForm.previousReview')} closing={step.previous.review} />
          )}
          <fieldset disabled={busy} className="contents">
            <HumanStepForm fields={step.fields} verdict={step.verdict} values={values} onChange={setValues} errors={errors} />
          </fieldset>
          {formError && <p role="alert" data-human-form-error className="m-0 text-[12px] text-destructive">{formError}</p>}
          <div className="flex justify-end">
            <Button type="button" size="sm" data-human-submit disabled={busy || !step.open} onClick={() => void submit()}>
              {t(busy ? 'kanbanPipelines.humanForm.sending' : 'kanbanPipelines.humanForm.submit')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
