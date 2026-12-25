/**
 * What a drag of files from the computer may install: one `.tgz` or `.zip`
 * within the upload bound. A folder cannot be taken: the page gets no path
 * for it (`File.path` is gone from Electron and the bridge offers no other),
 * and the daemon only reads an archive or a path.
 */
import { t } from '@/lib/i18n';
import { PLUGIN_UPLOAD_MAX_BYTES } from '@/lib/plugin-install';

export type PluginDrop =
  | { ok: true; file: File }
  | { ok: false; reason: 'many' | 'folder' | 'format' | 'tooLarge' };

const ARCHIVE_NAME = /\.(tgz|tar\.gz|zip)$/i;

const REFUSALS = {
  many: 'pluginsPage.install.drop.many',
  folder: 'pluginsPage.install.drop.folder',
  format: 'pluginsPage.install.drop.format',
  tooLarge: 'pluginsPage.install.errors.too-large',
} as const;

/** Files of the computer, not a drag of the app's own (widgets, islands, menus). */
export function carriesFiles(data: DataTransfer | null): data is DataTransfer {
  return data !== null && Array.from(data.types).includes('Files');
}

/** Only during the `drop` event: the browser empties the transfer once it returns. */
export function readPluginDrop(data: DataTransfer): PluginDrop | null {
  const items = Array.from(data.items ?? []).filter((item) => item.kind === 'file');
  const files = Array.from(data.files);
  if (items.length > 1 || files.length > 1) return { ok: false, reason: 'many' };
  if (items[0]?.webkitGetAsEntry?.()?.isDirectory) return { ok: false, reason: 'folder' };
  const file = files[0];
  if (!file) return null;
  if (!ARCHIVE_NAME.test(file.name)) return { ok: false, reason: 'format' };
  if (file.size > PLUGIN_UPLOAD_MAX_BYTES) return { ok: false, reason: 'tooLarge' };
  return { ok: true, file };
}

export function pluginDropRefusal(reason: keyof typeof REFUSALS): string {
  return t(REFUSALS[reason]);
}
