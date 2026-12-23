'use client';

/** What the publisher's sign-in page answered, said where the person lands. */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { OAuthOutcome } from './actions-context';

export function OutcomeBanner({ outcome, name }: { outcome: OAuthOutcome; name?: string }): ReactElement {
  const text = outcome.ok
    ? name ? t('connectorsSpace.outcome.done', { name }) : t('mcpPage.authorized')
    : name
      ? t('connectorsSpace.outcome.failed', { name, error: outcome.error || t('apiErrors.unknown') })
      : t('mcpPage.oauthFailed', { error: outcome.error || t('apiErrors.unknown') });
  return (
    <p
      role={outcome.ok ? 'status' : 'alert'}
      data-oauth-outcome={outcome.ok ? 'success' : 'error'}
      className={cn('m-0 mt-4 break-words rounded-xl px-4 py-3 text-[13.5px]', outcome.ok ? 'bg-success/10' : 'bg-destructive/10 text-destructive')}
    >
      {text}
    </p>
  );
}
