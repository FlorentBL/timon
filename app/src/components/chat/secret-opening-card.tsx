'use client';

/**
 * "ACME_TOKEN was created by the agent. Nobody receives it for now." — the card
 * a mission's conversation shows when it created a secret (or asked for a
 * persistent one) that no recipient has yet, with the one gesture that opens
 * it: to this agent, to the project, or later.
 *
 * Opening is a superadmin's, in a browser session: the buttons are not offered
 * to anyone else, and the daemon refuses them anyway. The card closes by
 * itself (`secret_opening_resolved`) once a recipient exists or the secret is
 * deleted. Colours come from the theme only; the accent is the main button's.
 */

import { useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { apiErrorMessage } from '@/lib/api-error';
import { useMe } from '@/hooks/use-me';
import { t } from '@/lib/i18n';
import { openSecretTo, type SecretOpeningTarget, type SecretOpeningView } from '@/lib/secret-openings';
import { cn } from '@/lib/utils';

/** Stands for the name while the sentence is translated, so the name can be set in its own face. */
const NAME_MARK = '\uE000';

export function SecretOpeningCard({ opening, highlighted = false }: { opening: SecretOpeningView; highlighted?: boolean }): ReactElement {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  // "Later" only folds the card on this screen: the secret stays closed, the card stays in the history.
  const [later, setLater] = useState(false);
  const canOpen = me?.user?.is_superadmin === true;
  const pending = opening.status === 'pending';

  const open = async (to: SecretOpeningTarget): Promise<void> => {
    if (busy || !pending) return;
    setBusy(true);
    try {
      const outcome = await openSecretTo(opening, to);
      // Success: the daemon closes the card with its event.
      if (!outcome.ok) toast.error(outcome.status === 0 ? t('secretsAgent.failed') : apiErrorMessage(outcome.body, t('secretsAgent.failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-xl rounded-tl-sm border border-border bg-card px-3.5 py-3 text-[13px] shadow-elev-1 dark:bg-surface-2',
        highlighted && 'ring-2 ring-ring',
      )}
      data-secret-opening={opening.status}
    >
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium">
          {t('secretsAgent.title', { name: NAME_MARK, agent: opening.agent }).split(NAME_MARK).flatMap((part, i) => (
            i === 0 ? [part] : [
              // code-font: an environment variable name
              <span key={i} className="font-mono">{opening.name}</span>,
              part,
            ]
          ))}
        </span>{' '}
        <span className="text-muted-foreground">{t('secretsAgent.nobody')}</span>
      </p>
      {pending && !later && canOpen && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" className="h-7" disabled={busy} onClick={() => void open('agent')} data-decision="agent">
            {t('secretsAgent.openAgent')}
          </Button>
          {opening.project && (
            <Button type="button" size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => void open('project')} data-decision="project" title={t('secretsAgent.openProjectTitle', { project: opening.project })}>
              {t('secretsAgent.openProject')}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" className="h-7 text-muted-foreground" disabled={busy} onClick={() => setLater(true)} data-decision="later">
            {t('secretsAgent.later')}
          </Button>
        </div>
      )}
      {pending && !later && !canOpen && <span className="text-[11.5px] text-muted-foreground">{t('secretsAgent.askAdmin')}</span>}
      {pending && later && <span className="text-[11.5px] text-muted-foreground" data-secret-opening-later="">{t('secretsAgent.laterNote')}</span>}
      {!pending && (
        <span className="w-fit rounded bg-muted px-2 py-0.5 text-[11px] text-muted-foreground" data-secret-opening-state={opening.status}>
          {t(`secretsAgent.state.${opening.status}`)}
        </span>
      )}
    </div>
  );
}
