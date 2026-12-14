/**
 * How a permission mode reads on screen: one name and one line per mode,
 * shared by every selector (the chat's menu, a task, a role, an agent).
 */
import { t as i18n } from '@/lib/i18n';

/** Levels the menu knows how to name. Anything else is shown by its raw name:
 *  a mode set by an administrator must stay legible, not vanish. */
const KNOWN = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions', 'dontAsk'] as const;

export function permissionModeLabel(mode: string): string {
  return (KNOWN as readonly string[]).includes(mode) ? i18n(`chatPage.permMode.label.${mode}`) : mode;
}

export function permissionModeHint(mode: string): string | null {
  return (KNOWN as readonly string[]).includes(mode) ? i18n(`chatPage.permMode.hint.${mode}`) : null;
}
