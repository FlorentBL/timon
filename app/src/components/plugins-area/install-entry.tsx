'use client';

/** "Install a file": the gallery's panel, in a dialog. Superadmin only. */
import { useState, type ReactElement } from 'react';
import { Upload } from 'lucide-react';
import { PluginInstallPanel } from '@/components/plugin-install-panel';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { usePluginsArea } from './area-data';
import type { SpaceGesture } from './space-nav';

/** The gesture, `null` without the right, and the dialog it opens. */
export function useInstallFile(): { gesture: SpaceGesture | null; dialog: ReactElement | null } {
  const { canInstall, reload } = usePluginsArea();
  const [open, setOpen] = useState(false);
  if (!canInstall) return { gesture: null, dialog: null };
  return {
    gesture: {
      id: 'install-file',
      run: () => setOpen(true),
      current: false,
      icon: Upload,
      label: t('pluginsArea.sidebar.installFile'),
      sheet: { icon: Upload, title: t('pluginsArea.mobile.file.title'), text: t('pluginsArea.mobile.file.text'), rank: 4 },
    },
    dialog: (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-auto" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('pluginsArea.sidebar.installFile')}</DialogTitle>
          </DialogHeader>
          <PluginInstallPanel onInstalled={reload} />
        </DialogContent>
      </Dialog>
    ),
  };
}
