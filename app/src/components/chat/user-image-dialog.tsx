'use client';

/**
 * The enlarged view of an image the user sent: the same dialog as an agent's
 * media card (`media-block.tsx`), so both kinds of image open the same way.
 */

import React from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';

export function UserImageDialog({ src, onClose }: { src: string | null; onClose: () => void }) {
  return (
    <Dialog open={src !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="chat-media-lightbox max-w-[min(96vw,1400px)] p-3">
        <DialogTitle className="sr-only">{t('chatMedia.image')}</DialogTitle>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src && <img className="chat-media-full" src={src} alt={t('chatMedia.image')} />}
      </DialogContent>
    </Dialog>
  );
}
