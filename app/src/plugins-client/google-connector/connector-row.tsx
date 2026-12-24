'use client';

/**
 * The Google connector in the Connectors space (`mcp.featured`): one card that
 * says how many accounts are connected and opens the connector's page, where
 * every setting lives. Nothing is configured from the card.
 */

import type { ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { TonePill } from '@/components/provider-page/provider-status-pill';
import { useMcpTab } from '@/lib/mcp-tab-context';
import { t } from '@/lib/i18n';
import { useGoogleAccounts } from './api';
import { connectorStatus } from './status';
import { GOOGLE_CONNECTOR_ROUTE, connectorAbsent } from './model';
import { GoogleMark } from './parts';

/** Whether the view's search names the connector: by its name or one of its services, accents and case ignored. */
export function googleRowMatches(query: string): boolean {
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const q = fold(query.trim());
  if (!q) return true;
  const words = ['google', t('googleConnector.title'), t('googleConnector.service.gmail'), t('googleConnector.service.calendar'), t('googleConnector.service.drive')];
  return words.some((w) => fold(w).includes(q));
}

export function GoogleConnectorRow(): ReactElement | null {
  const router = useRouter();
  const tab = useMcpTab();
  const { state } = useGoogleAccounts();
  // No `mcp:manage`, or the module answers nothing: the card is not this person's.
  // No Google client in this install either: the connector does not exist here.
  // It belongs to no category of the official connectors.
  if (tab?.category || state.kind !== 'ready' || connectorAbsent(state.answer.connector) || !googleRowMatches(tab?.query ?? '')) return null;
  const status = connectorStatus(state.answer);
  return (
    <section aria-labelledby="mcp-google-connector" className="mb-8" data-google-connector-row>
      <h2 id="mcp-google-connector" data-toc={t('googleConnector.title')} className="m-0 mb-3 text-[18px] font-semibold -tracking-[0.01em]">
        {t('googleConnector.title')}
      </h2>
      <button type="button" onClick={() => router.push(GOOGLE_CONNECTOR_ROUTE)}
        className="flex w-full items-center gap-3 rounded-[20px] bg-card p-4 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="grid size-11 shrink-0 place-items-center rounded-[26%] bg-muted"><GoogleMark className="size-5" /></span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block truncate text-[14.5px] font-semibold">{t('googleConnector.rowTitle')}</span>
          <TonePill tone={status.tone}>{status.text}</TonePill>
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </section>
  );
}
