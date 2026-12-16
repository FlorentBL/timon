/**
 * `TIMON_RELEASES_URL`: the release list a test machine reads instead of
 * timon-ai.com's, so `timon upgrade` and the web app's update are tried end to
 * end without publishing anything (docs/AUTO-UPDATE.md §12).
 *
 * Read from the environment or `timon.config.json` only. The settings table
 * is writable from a browser (`PUT /api/ui/settings`), and this value decides
 * where installers come from: the setting is hidden, so the registry already
 * skips the table, and the source is checked here again all the same.
 */
import { resolve } from '../../settings.js';

export const RELEASES_URL_SETTING = 'TIMON_RELEASES_URL';

export function releasesUrlOverride(): string | null {
  const setting = resolve(RELEASES_URL_SETTING);
  if (!setting || (setting.source !== 'env' && setting.source !== 'config')) return null;
  const value = String(setting.value).trim();
  return value || null;
}
