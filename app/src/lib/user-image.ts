/**
 * An image the user sent, in their own bubble.
 *
 * The bubble is an HTML string (`dangerouslySetInnerHTML`), so the thumbnail
 * cannot carry a React handler: it is a button the thread's click listener
 * recognises, and the thread opens the image in a dialog. It used to be a link
 * to the `data:` address in a new tab, which browsers refuse to open: clicking
 * did nothing.
 */
import { t } from '@/lib/i18n';

const MARK = 'data-user-image';

/** Anything else falls back to png. */
const MIME = /^image\/(png|jpeg|jpg|gif|webp|svg\+xml)$/;

/** The `data:` address of an image block, built from whitelisted parts only. */
export function userImageSrc(mediaType: unknown, data: unknown): string {
  const raw = String(mediaType || 'image/png');
  const mime = MIME.test(raw) ? raw : 'image/png';
  // The base64 alphabet has no HTML-significant character: what is left is
  // safe to interpolate in an attribute.
  return `data:${mime};base64,${String(data).replace(/[^A-Za-z0-9+/=]/g, '')}`;
}

function attr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The thumbnail in the bubble. `src` comes from `userImageSrc`. */
export function userImageHtml(src: string): string {
  const label = attr(t('chatMedia.enlarge'));
  return `<button type="button" ${MARK} aria-label="${label}" title="${label}"`
    + ` style="display:inline-block;padding:0;border:0;background:transparent;cursor:zoom-in;">`
    + `<img src="${src}" alt="user image" style="max-width:280px;max-height:280px;border-radius:8px;border:1px solid hsl(var(--border));margin:.2em 0;display:inline-block;" />`
    + `</button>`;
}

/** The image a click in the thread asks to enlarge, or null when it landed elsewhere. */
export function clickedUserImage(target: EventTarget | null): string | null {
  const el = target as { closest?: (selector: string) => Element | null } | null;
  const button = el?.closest?.(`button[${MARK}]`);
  const src = button?.querySelector('img')?.getAttribute('src');
  return src && src.startsWith('data:image/') ? src : null;
}
