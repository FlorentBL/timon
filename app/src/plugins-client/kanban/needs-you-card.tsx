'use client';

/**
 * A tile of the board's "Needs you" column: the job, the step its chain stops
 * at, who it waits for and until when. No agent's avatar: only a person moves
 * it. The answer button is there for whoever may answer, and nobody else.
 */
import { createContext, type HTMLAttributes, type ReactElement } from 'react';
import { UserRound } from 'lucide-react';
import { BoardCard } from '@/components/board-card';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { formatDateTime } from '@/lib/intl';
import { cn } from '@/lib/utils';

/**
 * Opens a person's step form on its own. Given by the board to its cards,
 * outside the `kanban.card` contract: without it, a card opens its task, whose
 * window holds the same form.
 */
export const AnswerStepContext = createContext<((stepId: string) => void) | null>(null);

export function NeedsYouCard({ title, step, who, deadlineAt, onOpen, onAnswer, ...rest }: {
  /** The job's title, not the step's own task's. */
  title: string;
  step: string;
  /** Who it waits for, as a sentence. */
  who: string;
  deadlineAt: number | null;
  onOpen: () => void;
  /** Null when the viewer is not the one who may answer. */
  onAnswer: (() => void) | null;
} & Omit<HTMLAttributes<HTMLElement>, 'title' | 'children'>): ReactElement {
  return (
    <BoardCard
      {...rest}
      data-needs-you-card=""
      onOpen={onOpen}
      title={<span data-card-title="">{title}</span>}
      context={(
        <>
          <span className="break-words text-[12px] text-muted-foreground">{t('kanbanPipelines.needsYou.step', { step })}</span>
          <span className={cn('flex items-start gap-1.5 text-[11.5px]', onAnswer ? 'font-medium text-warning' : 'text-muted-foreground')}>
            <UserRound className="mt-px size-3.5 flex-none" aria-hidden />
            <span className="min-w-0 break-words">
              {who}
              {deadlineAt !== null && (
                <span className="font-normal tabular-nums">
                  {' · '}{t('kanbanPipelines.boardCard.personDeadline', { date: formatDateTime(deadlineAt, { dateStyle: 'short', timeStyle: 'short' }) })}
                </span>
              )}
            </span>
          </span>
          {onAnswer && (
            <Button type="button" size="sm" data-needs-you-answer="" onClick={onAnswer} className="mt-1 h-8 w-full">
              {t('kanbanPipelines.needsYou.answer')}
            </Button>
          )}
        </>
      )}
    />
  );
}
