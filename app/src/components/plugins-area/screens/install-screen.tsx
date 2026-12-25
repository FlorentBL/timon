'use client';

/**
 * `/plugins/install`: the file being installed. The tab holds it, not the
 * address: reloaded, or opened from a link, there is nothing to show and the
 * reader is taken to the marketplace.
 */
import { useEffect, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { PluginInstallView } from '@/components/plugin-page/install-view';
import { PLUGINS_HOME } from '@/lib/plugins-routes';
import { useInstallPage } from '../install-page';
import { AreaPending } from '../pending';

export function InstallScreen(): ReactElement {
  const router = useRouter();
  const session = useInstallPage()?.session ?? null;
  const preview = session?.open ? session.preview : null;
  const empty = preview === null;

  useEffect(() => {
    if (empty) router.replace(PLUGINS_HOME);
  }, [empty, router]);

  if (!session || !preview) return <AreaPending />;
  return (
    <PluginInstallView
      preview={preview}
      busy={session.installing}
      notice={session.notice}
      onInstall={session.install}
    />
  );
}
