'use client';

/**
 * The settings a plugin declares, one row each: its title, its value, and one
 * action. No field stays on screen: "Change" opens a dialog with that one
 * field. A secret is never read back, only said set or not.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { toast } from 'sonner';
import { ProviderSettingRow } from '@/components/provider-page/provider-section';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import { splitSettingLabel } from '@/lib/plugin-gallery';

export type DeclaredSetting = { key: string; type: string; label: string };

type StoredSetting = DeclaredSetting & {
  default?: string | number | boolean;
  value?: unknown;
  configured: boolean;
};

function shownValue(setting: StoredSetting): string {
  if (setting.type === 'secret') return t(setting.configured ? 'pluginsPlugin.settings.set' : 'pluginsPlugin.settings.notSet');
  const value = setting.value ?? setting.default;
  if (setting.type === 'boolean') return t(value ? 'pluginsPlugin.settings.on' : 'pluginsPlugin.settings.off');
  return value === undefined || value === '' ? t('pluginsPlugin.settings.notSet') : String(value);
}

/** `canEdit`: the daemon only takes a value from a superadmin. */
export function SettingsRows({ pluginId, declared, canEdit }: {
  pluginId: string;
  declared: readonly DeclaredSetting[];
  canEdit: boolean;
}): ReactElement {
  const [stored, setStored] = useState<StoredSetting[] | null>(null);
  const [editing, setEditing] = useState<StoredSetting | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const address = `/api/ui/plugins/${encodeURIComponent(pluginId)}/settings`;

  const load = useCallback(async () => {
    const response = await fetch(address, { cache: 'no-store' }).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) as { settings?: StoredSetting[] } | null : null;
    setStored(body?.settings ?? null);
  }, [address]);

  useEffect(() => { void load(); }, [load]);

  const save = async (setting: StoredSetting, value: string | number | boolean): Promise<boolean> => {
    setSaving(setting.key);
    const response = await fetch(address, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: setting.key, value }),
    }).catch(() => null);
    setSaving(null);
    if (!response?.ok) {
      toast.error(t('settingsPage.saveError'));
      return false;
    }
    toast.success(t('settingsPage.saved'));
    await load();
    return true;
  };

  // Unreadable values: the names are still worth showing.
  if (stored === null) {
    return (
      <>
        {declared.map((setting) => (
          <ProviderSettingRow key={setting.key} title={splitSettingLabel(setting.label).title} />
        ))}
      </>
    );
  }

  return (
    <>
      {stored.map((setting) => {
        const { title, detail } = splitSettingLabel(setting.label);
        return (
          <ProviderSettingRow
            key={setting.key}
            data-setting={setting.key}
            title={title}
            status={<span className="block truncate tabular-nums" title={detail ?? undefined}>{shownValue(setting)}</span>}
            action={!canEdit ? undefined : setting.type === 'boolean' ? (
              <Switch
                checked={Boolean(setting.value ?? setting.default)}
                disabled={saving === setting.key}
                onCheckedChange={(checked) => void save(setting, checked)}
                aria-label={title}
              />
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setEditing(setting)}
                aria-label={t('pluginsPlugin.settings.changeNamed', { name: title })}
              >
                {t('pluginsPlugin.settings.change')}
              </Button>
            )}
          />
        );
      })}
      {editing && (
        <EditDialog
          setting={editing}
          busy={saving === editing.key}
          onClose={() => setEditing(null)}
          onSave={async (value) => { if (await save(editing, value)) setEditing(null); }}
        />
      )}
    </>
  );
}

function EditDialog({ setting, busy, onClose, onSave }: {
  setting: StoredSetting;
  busy: boolean;
  onClose: () => void;
  onSave: (value: string | number) => Promise<void>;
}): ReactElement {
  const { title, detail } = splitSettingLabel(setting.label);
  const [draft, setDraft] = useState(setting.type === 'secret' ? '' : String(setting.value ?? setting.default ?? ''));
  const empty = setting.type !== 'string' && draft.trim() === '';

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!empty) void onSave(setting.type === 'number' ? Number(draft) : draft);
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader className="text-left">
            <DialogTitle className="text-base">{title}</DialogTitle>
            <DialogDescription className={detail ? undefined : 'sr-only'}>{detail ?? title}</DialogDescription>
          </DialogHeader>
          <Input
            type={setting.type === 'secret' ? 'password' : setting.type === 'number' ? 'number' : 'text'}
            step={setting.type === 'number' ? 'any' : undefined}
            autoComplete="off"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label={title}
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t('pluginsPage.install.cancel')}</Button>
            <Button type="submit" disabled={busy || empty}>{t('settingsPage.save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
