'use client';

/**
 * The sheet shown BEFORE a plugin of the catalog, or an update, is installed,
 * over whatever screen asked for it. It is dressed as the page of a plugin,
 * without its banner, which the page underneath already shows, and holds the
 * same agreements as the page of a file (`plugin-install-consents.tsx`).
 */
import type { ReactElement } from 'react';
import { InstallAction, InstallConsents, InstallMeta, useInstallConsents, type InstallClick } from '@/components/plugin-install-consents';
import { PluginInstallTeam } from '@/components/plugin-install-team';
import { PluginKindBadge } from '@/components/plugin-kind-badge';
import { previewModel } from '@/components/plugin-page/preview-model';
import { PluginSettingsFold } from '@/components/plugin-settings-fold';
import { PluginTile } from '@/components/plugins-area/pieces';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { t } from '@/lib/i18n';
import type { PluginPreview } from '@/lib/plugin-install';

type SheetProps = {
  preview: PluginPreview;
  open: boolean;
  busy: boolean;
  /** Why the sheet was shown again (the daemon found it stale at the click). */
  notice?: string | null;
  onOpenChange: (open: boolean) => void;
  /** Where focus goes when the sheet closes: it has no trigger of its own (`useReturnFocus`). */
  onCloseAutoFocus?: (event: Event) => void;
  onInstall: InstallClick;
};

export function PluginInstallDialog({ preview, ...rest }: Omit<SheetProps, 'preview'> & { preview: PluginPreview | null }): ReactElement | null {
  return preview ? <InstallSheet preview={preview} {...rest} /> : null;
}

function InstallSheet({ preview, open, busy, notice, onOpenChange, onCloseAutoFocus, onInstall }: SheetProps): ReactElement {
  const consents = useInstallConsents({ preview, busy, active: open, onInstall, onLeave: () => onOpenChange(false) });
  const model = previewModel(preview);
  const inserts = [...preview.slots, ...(preview.route ? [preview.route] : [])];
  const declares = Object.entries(preview.declares).map(([name, mode]) => `${name} (${mode})`);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="max-h-[min(90vh,820px)] gap-0 overflow-hidden p-0 sm:max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
        <ScrollArea className="max-h-[min(70vh,660px)]">
          <div className="flex flex-col gap-4 p-6">
            <DialogHeader className="space-y-3 text-left">
              <div className="flex items-center gap-3.5 pr-6">
                <PluginTile value={{ id: model.id, name: model.name, category: model.category, brand: model.brand, iconUrl: model.iconUrl, imageUrl: null, size: 'md' }} />
                <div className="min-w-0">
                  <DialogTitle className="text-[18px] leading-tight">{model.name}</DialogTitle>
                  <p className="m-0 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground"><InstallMeta consents={consents} /></p>
                </div>
              </div>
              {preview.kind.length > 0 && (
                <div className="flex flex-wrap gap-1.5">{preview.kind.map((kind) => <PluginKindBadge key={kind} kind={kind} />)}</div>
              )}
              <DialogDescription className={preview.description ? 'text-sm leading-relaxed text-muted-foreground' : 'sr-only'}>
                {preview.description ?? model.name}
              </DialogDescription>
            </DialogHeader>

            <InstallConsents consents={consents} notice={notice} />

            {preview.team && <PluginInstallTeam team={preview.team} />}

            <dl className="m-0 space-y-2 text-[12px]">
              <Row label={t('pluginsPage.install.facts.package')} values={[preview.pkg]} />
              {inserts.length > 0 && <Row label={t('pluginsPage.inserts')} values={inserts} />}
              {declares.length > 0 && <Row label={t('pluginsPage.declares')} values={declares} />}
              {preview.contains.length > 0 && <Row label={t('pluginsPage.contains')} values={preview.contains} />}
              {preview.modifies.length > 0 && <Row label={t('pluginsPage.modifies')} values={preview.modifies} />}
              {preview.webhooks.length > 0 && <Row label={t('pluginsPage.install.webhooks')} values={preview.webhooks} />}
              <Row label={t('pluginsPage.install.source')} values={[t(`pluginsPage.install.origin.${preview.origin}`)]} />
            </dl>

            <PluginSettingsFold labels={preview.settings} />
          </div>
        </ScrollArea>

        <DialogFooter className="items-start gap-2 px-6 pb-5 pt-3 sm:gap-0">
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t('pluginsPage.install.cancel')}
          </Button>
          <InstallAction consents={consents} className="max-sm:w-full max-sm:items-stretch max-sm:text-center" />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, values }: { label: string; values: string[] }): ReactElement {
  return (
    <div className="flex flex-wrap items-baseline gap-1.5">
      <dt className="m-0 w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-wrap gap-1">
        {values.map((value) => (
          <span key={value} className="break-all rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{value}</span>
        ))}
      </dd>
    </div>
  );
}
