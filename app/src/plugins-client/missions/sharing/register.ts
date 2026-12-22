'use client';

/**
 * The client half of sharing a conversation read-only, registered by
 * `@timon/missions`: two boot slots' occupants (always there, they paint
 * nothing until a conversation is shared or the menu asks), and the
 * "Shared with me" card, which exists only while the licence carries several
 * accounts (Free keeps one: nobody could share with them).
 */

import dynamic from 'next/dynamic';
import { sseOn } from '@/lib/sse-stream';
import { t } from '@/lib/i18n';
import { sharingAvailable } from '@/lib/mission-sharing';
import type { PublicLicense } from '@/lib/license';
import type { WidgetProps } from '@/components/widget-host/widget-props';
import { CHAT_READ_ONLY_SLOT, MISSION_SHARE_SLOT } from '@/lib/plugin-host/slots';
import { registerWidget } from '../../widget';
import { widgetPicto } from '../../widget-pictos';
import type { BundledClientContext } from '../../types';
import { ReadOnlyChatBar } from './read-only-bar';

// Loaded on demand (docs/BUNDLE-SIZE.md): the dialog only opens from a menu.
const MissionShareDialog = dynamic(() => import('./share-dialog').then((m) => m.MissionShareDialog), { ssr: false });
const SharedWithMeWidget = dynamic<WidgetProps>(() => import('./shared-with-me-widget').then((m) => m.SharedWithMeWidget), { ssr: false });

async function readLicense(): Promise<PublicLicense | null> {
  try {
    const res = await fetch('/api/ui/license', { cache: 'no-store' });
    return res.ok ? await res.json() as PublicLicense : null;
  } catch {
    return null;
  }
}

export function registerMissionSharing(ctx: BundledClientContext): void {
  ctx.register({ slot: CHAT_READ_ONLY_SLOT, fallback: true }, ReadOnlyChatBar);
  ctx.register({ slot: MISSION_SHARE_SLOT, fallback: true }, MissionShareDialog);

  if (typeof window === 'undefined') return;
  let dropCard: (() => void) | null = null;
  let disposed = false;
  const sync = async () => {
    const offered = sharingAvailable(await readLicense());
    if (disposed) return;
    if (offered && !dropCard) {
      dropCard = registerWidget(ctx, {
        key: 'shared-with-me',
        widget: {
          title: t('widgetCatalog.sharedWithMe.title'),
          icon: widgetPicto('sharedWithMe'),
          description: t('widgetCatalog.sharedWithMe.description'),
          zone: 'chat.left.widget',
          height: 220,
          minHeight: 120,
        },
        Component: SharedWithMeWidget,
      });
    } else if (!offered && dropCard) {
      dropCard();
      dropCard = null;
    }
  };
  void sync();
  // A plan change reaches the card without a reload.
  const unsubscribe = sseOn('license_changed', () => { void sync(); });
  ctx.onDispose(() => {
    disposed = true;
    unsubscribe();
    dropCard?.();
    dropCard = null;
  });
}
