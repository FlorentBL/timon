/**
 * The `<head>` of a standalone app's window: ITS manifest, its name and its
 * icons, never Timon's. "Add to Home Screen" on this page then creates an
 * icon under the app's name and logo, apart from Timon's PWA
 * (`lib/standalone-pwa.ts`).
 *
 * Timon's manifest (`app/manifest.ts`) is dropped here (`manifest: null`) and
 * the app's is named by hand: the browser fetches a manifest WITHOUT cookies
 * unless the link says `crossorigin="use-credentials"`, which Next's own tag
 * does not, and the app's manifest is behind the session.
 */
import type { Metadata } from 'next';
import type { ReactElement, ReactNode } from 'react';
import { isStandaloneAppId, standaloneAppIn, type StandaloneAppSummary } from '@/lib/standalone-app';
import { STANDALONE_PWA_FILES, standaloneHeadLinks, standalonePwaPath } from '@/lib/standalone-pwa';
import { fetchForRender } from '@/lib/ui/server-workspace';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

/** The person's app, read with their session; `null` signed out, unknown, or when Timon does not answer. */
async function readApp(id: string): Promise<StandaloneAppSummary | null> {
  if (!isStandaloneAppId(id)) return null;
  try {
    const res = await fetchForRender('/api/standalone-apps');
    return res.ok ? standaloneAppIn(await res.json(), id) : null;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const app = await readApp(id);
  if (!app) return { manifest: null };
  const { apple } = standaloneHeadLinks(app, id);
  const tab = standalonePwaPath(id, app.logo?.startsWith('data:image/png') ? STANDALONE_PWA_FILES.png192 : STANDALONE_PWA_FILES.svg);
  return {
    title: app.name,
    manifest: null,
    // iOS names the home-screen icon from this tag, and draws it from the apple-touch-icon.
    appleWebApp: { capable: true, title: app.name, statusBarStyle: 'black-translucent' },
    icons: {
      icon: [{ url: tab }],
      // An SVG logo gets its iPhone icon drawn by the window itself (`standalone-home-screen.tsx`).
      apple: apple ? [{ url: apple, sizes: '180x180', type: 'image/png' }] : [],
    },
  };
}

export default async function StandaloneAppLayout({ children, params }: Props & { children: ReactNode }): Promise<ReactElement> {
  const { id } = await params;
  return (
    <>
      {isStandaloneAppId(id) ? (
        // React places this tag in the document's <head>.
        <link rel="manifest" href={standalonePwaPath(id, STANDALONE_PWA_FILES.manifest)} crossOrigin="use-credentials" />
      ) : null}
      {children}
    </>
  );
}
