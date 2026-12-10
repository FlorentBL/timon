// Adapted from "Timon in Chrome" (MIT, Florent BL), the extension this one absorbs. See THIRD_PARTY_NOTICES.md.
// Pure helpers shared by the service worker and the Node tests.

// The daemon's own rule for an agent name: the same pattern guards both ends.
export const AGENT_PATTERN = /^[\w.-]{1,64}$/;

// Sites are kept without "www." and a rule on a site covers its subdomains.
export function siteOf(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Invalid URL: ' + url); }
  if (parsed.protocol === 'about:' && parsed.href === 'about:blank') return null;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Only http(s) pages are allowed, not ' + parsed.protocol);
  return parsed.hostname.toLowerCase().replace(/^www\./, '');
}

export function matchSite(site, list = {}) {
  if (site === null) return 'about:blank';
  return Object.keys(list).find(h => site === h || site.endsWith('.' + h)) || null;
}

const KEYS = {
  enter: ['Enter', 'Enter', 13, '\r'], return: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9],
  escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27], backspace: ['Backspace', 'Backspace', 8],
  delete: ['Delete', 'Delete', 46], space: [' ', 'Space', 32, ' '], arrowup: ['ArrowUp', 'ArrowUp', 38],
  arrowdown: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39],
  up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34]
};
const MODIFIERS = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const EDIT_COMMANDS = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' };

// "cmd+a Backspace" -> CDP key events, one chord per space-separated token.
export function parseKeys(text) {
  if (!text || !text.trim()) throw new Error('Missing key');
  return text.trim().split(/\s+/).map(chord => {
    const parts = chord.split('+');
    const name = parts.pop();
    let modifiers = 0;
    for (const m of parts) {
      const bit = MODIFIERS[m.toLowerCase()];
      if (!bit) throw new Error('Unknown modifier: ' + m);
      modifiers |= bit;
    }
    const known = KEYS[name.toLowerCase()];
    let key, code, keyCode, text;
    if (known) [key, code, keyCode, text] = known;
    else if (name.length === 1) {
      key = name; keyCode = name.toUpperCase().charCodeAt(0);
      code = /[a-z]/i.test(name) ? 'Key' + name.toUpperCase() : /\d/.test(name) ? 'Digit' + name : '';
      text = name;
    } else if (/^f([1-9]|1[0-2])$/i.test(name)) {
      key = code = name.toUpperCase(); keyCode = 111 + Number(name.slice(1));
    } else throw new Error('Unknown key: ' + name);
    const command = (modifiers & 6) && name.length === 1 ? EDIT_COMMANDS[name.toLowerCase()] : undefined;
    if (modifiers & 7) text = undefined; // chords with alt/ctrl/cmd do not insert characters
    return { key, code, windowsVirtualKeyCode: keyCode, modifiers, text, commands: command ? [command] : undefined };
  });
}

/**
 * A ref read_page or find gave: "ref_15" for the page's own frame, "ref_f2_15" for the element 15 of the frame f2 (an iframe,
 * which read_page numbers when it lists it). Anything else is left to the page to refuse as unknown.
 */
export function parseRef(ref) {
  const m = /^ref_(?:f(\d+)_)?(\d+)$/.exec(String(ref ?? ''));
  return m ? { frame: m[1] === undefined ? null : Number(m[1]), ref: `ref_${m[2]}` } : { frame: null, ref: String(ref ?? '') };
}

/** The origin an iframe is judged by: its address, else (about:srcdoc, blank) the origin it inherited. Null: nothing to check. */
export function frameOriginOf(frame) {
  for (const candidate of [frame.url, frame.origin]) {
    if (/^https?:\/\//i.test(candidate ?? '')) { try { return new URL(candidate).origin; } catch { /* next */ } }
  }
  return null;
}

/**
 * What read_page, find and get_page_text call an iframe: its origin when it has one a person can read. An about:srcdoc or
 * about:blank frame has the opaque-looking origin "://" (it inherits its parent's), shown as "same-origin (about:srcdoc)".
 */
export function frameSiteOf(frame) {
  const origin = frameOriginOf(frame);
  if (origin) return origin;
  const real = /^[a-z][a-z0-9+.-]*:\/\/[^/]+/i.test(frame.origin ?? '') ? frame.origin : null;
  if (real) return real;
  const address = /^about:/i.test(frame.url ?? '') ? frame.url : 'about:blank';
  return `same-origin (${address})`;
}

export function truncate(text, max) {
  return text.length > max ? text.slice(0, max) + `\n… [truncated: ${text.length - max} more characters]` : text;
}
