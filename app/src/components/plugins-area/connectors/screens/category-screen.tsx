'use client';

/** The official connectors of one category. */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { McpClient } from '@/app/(main)/mcp/mcp-client';
import { t } from '@/lib/i18n';
import { connectorsLocation } from '@/lib/plugins-routes';
import { Screen, ScreenHead } from '../../screen-parts';

export function ConnectorsCategoryScreen(): ReactElement {
  const location = connectorsLocation(usePathname());
  const category = location.view === 'category' ? location.category : undefined;
  return (
    <Screen testId="connectors-category">
      <ScreenHead title={category ? t(`apps.category.${category}`) : t('nav.connectors')} />
      <div className="mt-7">
        <McpClient category={category} />
      </div>
    </Screen>
  );
}
