'use client';

/**
 * Discover of the Connectors space: the official connectors, then the servers
 * of this machine. `?new=1` opens the form of a server, `?edit=<id>` one of
 * them.
 */
import type { ReactElement } from 'react';
import { useSearchParams } from 'next/navigation';
import { McpClient } from '@/app/(main)/mcp/mcp-client';
import { t } from '@/lib/i18n';
import { Screen, ScreenHead } from '../../screen-parts';

export function ConnectorsHomeScreen(): ReactElement {
  const params = useSearchParams();
  return (
    <Screen testId="connectors-home">
      <ScreenHead title={t('nav.connectors')} subtitle={t('pluginsArea.connectors.subtitle')} />
      <div className="mt-7">
        <McpClient openNew={params.get('new') === '1'} openId={params.get('edit')} />
      </div>
    </Screen>
  );
}
