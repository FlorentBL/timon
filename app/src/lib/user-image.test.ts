/**
 * An image the user sent opens from its thumbnail: the bubble carries a button
 * the thread's click listener recognises, never a link to a `data:` address
 * (browsers refuse to open one in a new tab, so the click did nothing).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clickedUserImage, userImageHtml, userImageSrc } from './user-image';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk';

/** The least of the DOM the click listener reads: `closest` up to the button, then its image. */
function thumbnail(html: string) {
  const src = /<img src="([^"]*)"/.exec(html)?.[1] ?? null;
  const button = { querySelector: (selector: string) => (selector === 'img' ? { getAttribute: () => src } : null) };
  const marked = /<button[^>]* data-user-image[ >]/.test(html);
  return { closest: (selector: string) => (marked && selector === 'button[data-user-image]' ? button : null) };
}

test('the address is built from whitelisted parts only', () => {
  assert.equal(userImageSrc('image/jpeg', PNG), `data:image/jpeg;base64,${PNG}`);
  assert.equal(userImageSrc(undefined, PNG), `data:image/png;base64,${PNG}`);
  assert.equal(userImageSrc('text/html', PNG), `data:image/png;base64,${PNG}`);
  assert.equal(userImageSrc('image/png', 'ab"><script>cd'), 'data:image/png;base64,abscriptcd');
});

test('the thumbnail is a labelled button, not a link the browser refuses to follow', () => {
  const html = userImageHtml(userImageSrc('image/png', PNG));
  assert.match(html, /^<button type="button" data-user-image /);
  assert.match(html, /aria-label="[^"]+"/);
  assert.match(html, /<img src="data:image\/png;base64,[^"]+" alt="user image"/);
  assert.doesNotMatch(html, /<a |href=|target=/);
});

test('a click on the thumbnail gives the image to enlarge; a click elsewhere gives nothing', () => {
  const src = userImageSrc('image/png', PNG);
  assert.equal(clickedUserImage(thumbnail(userImageHtml(src)) as unknown as EventTarget), src);
  assert.equal(clickedUserImage(thumbnail('<p>plain text</p>') as unknown as EventTarget), null);
  assert.equal(clickedUserImage(null), null);
});

test('only an inline image is enlarged: a button carrying another address is ignored', () => {
  const forged = '<button type="button" data-user-image ><img src="https://example.test/x.png" /></button>';
  assert.equal(clickedUserImage(thumbnail(forged) as unknown as EventTarget), null);
});
