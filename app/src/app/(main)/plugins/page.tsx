import { Suspense } from 'react';
import { PluginsClient } from './plugins-client';

export const dynamic = 'force-dynamic';

/**
 * The gallery: the plugins PRESENT on this machine, plugged in and unplugged,
 * and, while `@timon/marketplace` runs, a Discover tab listing the catalog
 * the daemon holds, with the same cards (plan §10.12).
 *
 * A Next route rather than a `kind: page` plugin: the plan (§10.12) allows it
 * explicitly until page-keyed slots are wired (volet 10).
 */
export default function PluginsPage() {
  return (
    <Suspense>
      <PluginsClient />
    </Suspense>
  );
}
