'use client';

/**
 * `/standalone/<id>`: the window of a standalone app (docs/PLUGINS.md,
 * "Standalone apps"). Outside `(main)` on purpose: the product layout is
 * never mounted here, only the app's page under its own title bar
 * (`components/standalone/standalone-window.tsx`). A malformed id is no app:
 * the window says so instead of asking the daemon.
 */
import { useParams } from 'next/navigation';
import { StandaloneWindow } from '@/components/standalone/standalone-window';

export default function StandaloneAppPage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  return <StandaloneWindow id={id} />;
}
