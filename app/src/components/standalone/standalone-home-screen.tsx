'use client';

/**
 * A standalone app's window in a phone's browser: the way to put the app on
 * the home screen, under its name and logo (`lib/home-screen.ts`). One line
 * under the title bar: on Android a button that opens Chromium's install
 * dialog, on iOS the two taps Safari asks for. Nothing on a computer, in the
 * desktop app, or once opened from the home screen. Closing the line keeps it
 * closed for this app, until the sheet of the plugin sends the person here to
 * add it.
 *
 * It also draws the iPhone's icon of an app whose logo is an SVG: iOS draws no
 * SVG on a home screen, the server has no rasteriser, and the browser does.
 */
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { Share, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import {
  ADD_TO_HOME_PARAM, currentHomeScreenPlatform, installPromptReady, promptInstall, runsFromHomeScreen, subscribeInstallPrompt,
  type HomeScreenPlatform,
} from '@/lib/home-screen';
import { STANDALONE_ICON_PLATE, type StandaloneAppSummary } from '@/lib/standalone-app';
import { badgeLogo } from '@/lib/standalone-install';
import { machineLocalStorage } from '@/lib/machines/machine-storage';

const DISMISSED_KEY = 'timon:standalone-home-dismissed:';
const APPLE_ICON_SIZE = 180;

function dismissed(id: string): boolean {
  try { return machineLocalStorage()?.getItem(`${DISMISSED_KEY}${id}`) === '1'; } catch { return false; }
}

function rememberDismissed(id: string): void {
  try { machineLocalStorage()?.setItem(`${DISMISSED_KEY}${id}`, '1'); } catch { /* storage refused: it comes back next time */ }
}

/** The logo drawn on its plate, `size` px a side, as a PNG `data:` URL; `null` when the browser cannot. */
async function drawIcon(logo: string, size: number): Promise<string | null> {
  try {
    const image = new Image(size, size);
    image.src = logo;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = STANDALONE_ICON_PLATE;
    ctx.fillRect(0, 0, size, size);
    // An SVG with a viewBox alone has no natural size: it fills the square.
    const w = image.naturalWidth || size;
    const h = image.naturalHeight || size;
    const ratio = Math.min(size / w, size / h);
    ctx.drawImage(image, (size - w * ratio) / 2, (size - h * ratio) / 2, w * ratio, h * ratio);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** Gives the page an `apple-touch-icon` when the server named none (an SVG logo, or none). */
function useAppleTouchIcon(app: StandaloneAppSummary, platform: HomeScreenPlatform | null): void {
  useEffect(() => {
    if (platform !== 'ios' || document.querySelector('link[rel="apple-touch-icon"]')) return;
    let live = true;
    let link: HTMLLinkElement | null = null;
    void drawIcon(app.logo ?? badgeLogo(app.name, app.id), APPLE_ICON_SIZE).then((href) => {
      if (!live || !href) return;
      link = document.createElement('link');
      link.rel = 'apple-touch-icon';
      link.setAttribute('sizes', `${APPLE_ICON_SIZE}x${APPLE_ICON_SIZE}`);
      link.href = href;
      document.head.appendChild(link);
    });
    return () => { live = false; link?.remove(); };
  }, [app.id, app.name, app.logo, platform]);
}

export function StandaloneHomeScreen({ app }: { app: StandaloneAppSummary }): ReactElement | null {
  // Read after mount: the server render knows neither the phone nor the display mode.
  const [platform, setPlatform] = useState<HomeScreenPlatform | null>(null);
  const [open, setOpen] = useState(false);
  const promptReady = useSyncExternalStore(subscribeInstallPrompt, installPromptReady, () => false);

  useEffect(() => {
    const found = runsFromHomeScreen() ? null : currentHomeScreenPlatform();
    setPlatform(found);
    const asked = new URLSearchParams(window.location.search).get(ADD_TO_HOME_PARAM) === '1';
    setOpen(found !== null && (asked || !dismissed(app.id)));
  }, [app.id]);

  useAppleTouchIcon(app, platform);

  // Android: nothing to offer until Chromium says the page can be installed.
  if (!open || !platform || (platform === 'android' && !promptReady)) return null;

  const close = (): void => { rememberDismissed(app.id); setOpen(false); };
  const add = async (): Promise<void> => {
    if (await promptInstall()) setOpen(false);
  };

  return (
    <div
      data-standalone-home={platform}
      role="region"
      aria-label={t('standaloneApp.home.label')}
      className="mx-3 mt-2 flex shrink-0 items-center gap-3 rounded-lg bg-muted px-3 py-2"
    >
      <p className="m-0 min-w-0 flex-1 text-[13px] leading-snug">
        {platform === 'ios' ? (
          <>
            {t('standaloneApp.home.iosBefore', { name: app.name })}
            <Share className="mx-1 inline size-3.5 align-[-2px]" aria-label={t('standaloneApp.home.share')} />
            {t('standaloneApp.home.iosAfter')}
          </>
        ) : t('standaloneApp.home.android', { name: app.name })}
      </p>
      {platform === 'android' ? (
        <Button type="button" size="sm" className="h-8 shrink-0" onClick={() => void add()}>{t('standaloneApp.home.add')}</Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 shrink-0"
        aria-label={t('standaloneApp.home.dismiss')}
        title={t('standaloneApp.home.dismiss')}
        onClick={close}
      >
        <X className="size-4" aria-hidden />
      </Button>
    </div>
  );
}
