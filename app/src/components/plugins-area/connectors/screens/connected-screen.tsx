'use client';

/** What agents can be given today: the connected connectors and the servers. */
import type { ReactElement } from 'react';
import { useSearchParams } from 'next/navigation';
import { McpClient } from '@/app/(main)/mcp/mcp-client';
import { t } from '@/lib/i18n';
import { Screen, ScreenHead } from '../../screen-parts';

export function ConnectorsConnectedScreen(): ReactElement {
  const params = useSearchParams();
  return (
    <Screen testId="connectors-connected">
      <ScreenHead title={t('pluginsArea.connectors.connected')} subtitle={t('pluginsArea.connectors.connectedSubtitle')} />
      <div className="mt-7">
        <McpClient connectedOnly openNew={params.get('new') === '1'} openId={params.get('edit')} />
      </div>
    </Screen>
  );
}
