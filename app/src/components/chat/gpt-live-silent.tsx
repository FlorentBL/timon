'use client';

import { Volume2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';

/**
 * Shown while the voice arrives but the device does not play it: a phone may
 * refuse to start a sound, and a click is what it accepts.
 */
export function GptLiveSilent({ onHear }: { onHear: () => void }) {
  return (
    <div role="status" className="relative z-30 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-2xl bg-popover px-3 py-2 text-popover-foreground shadow-md">
      <p className="text-[12px] leading-snug">{t('gptLive.silent')}</p>
      <Button type="button" size="sm" className="h-8 text-[12px]" onClick={onHear}>
        <Volume2 className="size-4" aria-hidden />
        {t('gptLive.hear')}
      </Button>
    </div>
  );
}
