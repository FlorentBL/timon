import { loadOnce } from '@/lib/load-once';

/**
 * The Settings dialog's code, fetched the first time somebody opens it. The
 * opening gesture starts it (`useSettingsNavigation().open`), the host awaits
 * the same load once `?settings=` is in the address: the download runs beside
 * the navigation instead of after it. Nothing loads it before a gesture.
 */
export const loadSettingsDialog = loadOnce(() => import('./settings-dialog'));
