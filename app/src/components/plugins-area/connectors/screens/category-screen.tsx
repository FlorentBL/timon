'use client';

/** The official connectors of one category. */
import { useMemo, type ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { t } from '@/lib/i18n';
import { MCP_FEATURED_SLOT, McpTabProvider } from '@/lib/mcp-tab-context';
import { connectorDomainKey } from '@/lib/plugin-browse';
import { Slot } from '@/lib/plugin-host/render';
import { connectorsLocation } from '@/lib/plugins-routes';
import { Screen, ScreenHead } from '../../screen-parts';

export function ConnectorsCategoryScreen(): ReactElement {
  const location = connectorsLocation(usePathname());
  const category = location.view === 'category' ? location.category : undefined;
  const tab = useMemo(() => ({ query: '', category }), [category]);
  return (
    <Screen testId="connectors-category">
      <ScreenHead title={category ? t(connectorDomainKey(category)) : t('pluginsArea.types.mcp')} />
      <div className="mt-7">
        <McpTabProvider value={tab}>
          <Slot name={MCP_FEATURED_SLOT} />
        </McpTabProvider>
      </div>
    </Screen>
  );
}
