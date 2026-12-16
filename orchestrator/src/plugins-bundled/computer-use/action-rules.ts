import type { ComputerActionRule } from '../../config/schema.js';

const MODIFIER: Readonly<Record<string, string>> = {
  ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift',
  meta: 'meta', cmd: 'meta', command: 'meta', super: 'meta', win: 'meta', windows: 'meta',
};
const KEY_ALIAS: Readonly<Record<string, string>> = {
  return: 'enter', esc: 'escape', del: 'delete', bksp: 'backspace', pgup: 'pageup', page_up: 'pageup',
  pgdn: 'pagedown', page_down: 'pagedown', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
};
const NAVIGATION = new Set(['escape', 'tab', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown']);
const KNOWN_KEYS = new Set([...NAVIGATION, 'enter', 'space', 'backspace', 'delete']);
const COMMON_SHORTCUTS = new Set(['a', 'b', 'c', 'f', 'i', 'n', 'q', 's', 'u', 'v', 'w', 'x', 'z', 'backspace', 'delete']);
const DEFAULT_ALLOWED_COMMANDS = new Set([
  'status', 'screenshot', 'list_windows', 'cursor_position', 'wait', 'wait_for', 'a11y_tree',
  'move', 'scroll', 'type', 'focus_window', 'open_app',
]);

function shortcutOf(raw: unknown): { name: string; key: string; modifiers: string[] } | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.toLowerCase().split('+').map((part) => part.trim());
  if (parts.length >= 2 && parts.at(-1) === '' && parts.at(-2) === '') parts.splice(-2, 2, '+');
  const modifiers: string[] = [];
  let key = '';
  for (const part of parts) {
    if (Object.hasOwn(MODIFIER, part)) modifiers.push(MODIFIER[part]!);
    else if (key || !part) return null;
    else key = Object.hasOwn(KEY_ALIAS, part) ? KEY_ALIAS[part]! : part;
  }
  if (!KNOWN_KEYS.has(key) && !/^(?:[a-z0-9`=\-\[\];',./+]|f(?:[1-9]|1[0-2]))$/.test(key)) return null;
  const ordered = [...new Set(modifiers)].sort();
  return { name: [...ordered, key].join('+'), key, modifiers: ordered };
}

export function computerActionDecision(command: string, args: Record<string, unknown>, rules: readonly ComputerActionRule[]): ComputerActionRule['decision'] {
  const shortcut = command === 'key' ? shortcutOf(args.keys) : null;
  if (command === 'key' && (!shortcut || rules.some((r) => r.shortcut !== undefined && !shortcutOf(r.shortcut)))) return 'deny';
  const rule = rules.find((r) => r.command === command
    && (r.action === undefined || r.action === args.action)
    && (r.shortcut === undefined || shortcutOf(r.shortcut)?.name === shortcut?.name));
  if (rule) return rule.decision;
  if (!shortcut) {
    // Its own person-only card is the confirmation; only a deny rule refuses it before that card.
    if (command === 'minimize_timon') return 'confirm';
    // A coordinate, mark or element ID does not tell us what activating or changing it will do.
    if (command === 'a11y_action') return args.action === 'focus' || args.action === 'scroll_into_view' ? 'allow' : 'deny';
    // Native typing can translate these into the same key events as Enter and Space.
    if (command === 'type' && typeof args.text === 'string' && /[\r\n]|^[ \t]* [ \t]*$/.test(args.text)) return 'confirm';
    return DEFAULT_ALLOWED_COMMANDS.has(command) ? 'allow' : 'deny';
  }
  const { key, modifiers } = shortcut;
  if (modifiers.length === 0) {
    // Space can press a focused button, arrows can change a selection, and a letter can be an accelerator.
    if (key === 'tab') return 'allow';
    return /^f\d+$/.test(key) ? 'deny' : 'confirm';
  }
  if (modifiers.length === 1 && modifiers[0] === 'shift') {
    if (key === 'tab') return 'allow';
    if (NAVIGATION.has(key) || key.length === 1) return 'confirm';
  }
  if (modifiers.length === 1 && (modifiers[0] === 'ctrl' || modifiers[0] === 'meta')) {
    if (COMMON_SHORTCUTS.has(key)) return 'confirm';
  }
  if (shortcut.name === 'alt+f4' || shortcut.name === 'meta+shift+delete') return 'confirm';
  return 'deny';
}
