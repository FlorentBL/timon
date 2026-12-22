'use client';

/** "Install a file" of the sidebar: the gallery's panel, in a dialog. Superadmin only. */
import { useState, type ReactElement } from 'react';
import { Upload } from 'lucide-react';
import { PluginInstallPanel } from '@/components/plugin-install-panel';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { usePluginsArea } from './area-data';
import { SIDEBAR_ENTRY } from './sidebar-link';

export function InstallFileEntry(): ReactElement | null {
  const { canInstall, reload } = usePluginsArea();
  const [open, setOpen] = useState(false);
  if (!canInstall) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn(SIDEBAR_ENTRY)}>
        <Upload className="h-4 w-4" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{t('pluginsArea.sidebar.installFile')}</span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-auto" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('pluginsArea.sidebar.installFile')}</DialogTitle>
          </DialogHeader>
          <PluginInstallPanel onInstalled={reload} />
        </DialogContent>
      </Dialog>
    </>
  );
}
