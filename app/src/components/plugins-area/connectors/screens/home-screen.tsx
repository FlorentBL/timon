'use client';

/**
 * Discover of the Connectors space: the bento, what is connected, then the
 * catalogue by category and whatever a plugin adds (`mcp.featured`).
 */
import { useMemo, type ReactElement } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { PageTocLayout } from '@/components/page-toc/page-toc';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { MCP_FEATURED_SLOT, McpTabProvider } from '@/lib/mcp-tab-context';
import { Slot, useSlotEntries } from '@/lib/plugin-host/render';
import { PAGE_TOC_SLOT } from '@/lib/plugin-host/slots';
import { CONNECTORS_CONNECTED, CONNECTORS_HOME } from '@/lib/plugins-routes';
import { SourceNotice } from '../../also-in';
import { Loading, Screen, ScreenHead } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { AccountConnectorsRow } from '../account-row';
import { useConnectorActions } from '../actions-context';
import { ConnectorsBento } from '../bento';
import { OutcomeBanner } from '../outcome-banner';
import { ConnectorGrid } from '../parts';
import { declaredFirst } from '../source';

export function ConnectorsHomeScreen(): ReactElement {
  const source = useAreaSources().connectors;
  const { canManage, outcome } = useConnectorActions();
  const declared = declaredFirst(source.items);
  const reading = source.status === 'idle' || source.status === 'loading';
  const tab = useMemo(() => ({ query: '' }), []);
  // The area's sidebar already lists the categories: a table of contents is
  // painted only for a plugin that took its slot.
  const tocClaimed = useSlotEntries(PAGE_TOC_SLOT).length > 0;
  const sections = (
    <>
      <ConnectorsBento entries={source.items} />
      {reading && <Loading />}
      {!reading && (
        <section aria-labelledby="connectors-declared" className="mt-10">
          <div className="mb-3 flex items-baseline gap-3">
            <h2
              id="connectors-declared"
              data-toc={t('pluginsArea.connectors.connected')}
              data-toc-count={declared.length}
              className="m-0 text-[18px] font-semibold -tracking-[0.01em]"
            >
              {t('pluginsArea.connectors.connected')} <span className="ml-1 font-normal tabular-nums text-muted-foreground">{declared.length}</span>
            </h2>
            {declared.length > 0 && (
              <Link href={CONNECTORS_CONNECTED} className="ml-auto text-[13px] font-medium text-primary hover:underline focus-visible:underline">
                {t('connectorsSpace.home.manage')}
              </Link>
            )}
          </div>
          {declared.length > 0
            ? <ConnectorGrid entries={declared} />
            : (
              <p className="m-0 max-w-[70ch] text-[13.5px] text-muted-foreground">
                {canManage ? t('connectorsSpace.home.nothing') : t('connectorsSpace.home.nothingReadOnly')}
              </p>
            )}
        </section>
      )}
      <div className="mt-10">
        <McpTabProvider value={tab}>
          <Slot name={MCP_FEATURED_SLOT} />
        </McpTabProvider>
      </div>
      {/* Last: the account's own connectors stay apart from what was set up here. */}
      <AccountConnectorsRow />
    </>
  );
  return (
    <Screen testId="connectors-home">
      <ScreenHead
        title={t('pluginsArea.types.mcp')}
        subtitle={t('pluginsArea.connectors.subtitle')}
        aside={canManage && (
          <Button asChild size="sm">
            <Link href={`${CONNECTORS_HOME}?new=1`}>
              <Plus aria-hidden />
              {t('pluginsArea.connectors.add')}
            </Link>
          </Button>
        )}
      />
      {outcome && <OutcomeBanner outcome={outcome} />}
      <SourceNotice space="connectors" standing={source} />
      {tocClaimed ? <PageTocLayout>{sections}</PageTocLayout> : sections}
    </Screen>
  );
}
