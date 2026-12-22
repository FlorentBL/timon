'use client';

/**
 * The product's occupant of `chat.read-only`: one line where the composer
 * would be, saying whose conversation this is and offering the one thing a
 * reader can do about it, stop following it.
 */

import { useState, type ReactElement } from 'react';
import { Eye } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useReadOnlyChat } from '@/components/chat/read-only-chat';
import { t } from '@/lib/i18n';

export function ReadOnlyChatBar(): ReactElement | null {
  const chat = useReadOnlyChat();
  const [busy, setBusy] = useState(false);
  if (!chat) return null;
  const { owner, leave } = chat;
  return (
    <div className="px-3 pb-3 pt-1" data-read-only-chat="">
      <div role="status" className="mx-auto flex w-full max-w-3xl items-center gap-3 rounded-xl bg-muted/60 px-4 py-2.5 text-[13px] dark:bg-surface-2">
        <Eye aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <p className="m-0 min-w-0 flex-1 truncate" title={owner ? t('missionSharing.readOnly.sharedBy', { name: owner.name }) : undefined}>
          <span className="font-medium">{t('missionSharing.readOnly.label')}</span>
          {owner && <span className="text-muted-foreground"> · {t('missionSharing.readOnly.sharedBy', { name: owner.name })}</span>}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 text-[12px] text-muted-foreground"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void leave().then((left) => { if (!left) setBusy(false); });
          }}
        >
          {t('missionSharing.leave')}
        </Button>
      </div>
    </div>
  );
}
