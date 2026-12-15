'use client';

/**
 * The "Secrets" tab of an agent: what it receives in its project, with the
 * reason in plain words, and, folded away, what the project holds that does
 * not reach it. Read from `GET /api/secrets/effective`: no resolution is done
 * here, so the tab can never say something the injection would not do.
 */

import { useState, type ReactElement } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { deliveredReason, fetchEffective, notReceivedReason } from '@/lib/secrets-effective';
import { ReadState, SecretList, SecretRow, SheetLabel, SheetNote, tr, untilLabel, useSecretsRead } from './sheet-parts';

export function AgentSecretsTab({ agent, project, backend }: { agent: string; project: string | null; backend?: string | null }): ReactElement {
  const slug = project?.trim() || null;
  const { loaded } = useSecretsRead((signal) => fetchEffective({ agent, project: slug, backend: backend || null }, signal), [agent, slug, backend]);
  const [folded, setFolded] = useState(true);

  return (
    <div className="flex flex-col gap-6" data-agent-secrets="">
      <section className="flex flex-col">
        <SheetLabel>
          {slug ? t('secretsViews.sheet.agent.inProject', { project: slug }) : t('secretsViews.sheet.agent.noProject')}
        </SheetLabel>
        <ReadState loaded={loaded} />
        {loaded.state === 'ready' ? (
          loaded.data.effective.length === 0 ? (
            <SheetNote>{t('secretsViews.sheet.agent.none')}</SheetNote>
          ) : (
            <SecretList label={t('secretsViews.sheet.agent.received')}>
              {loaded.data.effective.map((entry) => {
                const parts = [tr(deliveredReason(entry))];
                const until = untilLabel(entry.expires_at);
                if (until) parts.push(until);
                if (entry.usage === 'broker') parts.push(t('secretsViews.sheet.broker'));
                if (!entry.configured) parts.push(t('secretsViews.sheet.noValue'));
                return <SecretRow key={`${entry.secret_id}`} name={entry.name} line={parts.join(' · ')} />;
              })}
            </SecretList>
          )
        ) : null}
      </section>

      {loaded.state === 'ready' && loaded.data.not_received.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => setFolded((v) => !v)}
            data-agent-secrets-fold=""
            className="w-fit rounded-md text-left text-[13px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('secretsViews.sheet.agent.notReceived', { count: loaded.data.not_received.length })} {folded ? '›' : '⌄'}
          </button>
          {!folded ? (
            <SecretList label={t('secretsViews.sheet.agent.notReceivedList')}>
              {loaded.data.not_received.map((entry) => (
                <SecretRow key={entry.secret_id} name={entry.name} line={tr(notReceivedReason(entry))} />
              ))}
            </SecretList>
          ) : null}
        </section>
      ) : null}

      <div>
        <Button asChild variant="outline" size="sm">
          <Link href="/secrets" data-agent-secrets-open="">{t('secretsViews.sheet.agent.open')}</Link>
        </Button>
      </div>
    </div>
  );
}
