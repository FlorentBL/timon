/**
 * Print from the file preview: the previewed content, never the whole window.
 *
 * What the preview drew (an Office document, a picture) is copied into a
 * hidden frame of its own, with the page's stylesheets, and that frame is
 * printed. A PDF is printed by the browser's own viewer, already in a frame.
 * The copy is made of nodes (`importNode`), never of markup: what a document
 * contains stays text.
 */

const FRAME_ATTRIBUTE = 'data-preview-print-frame';

/**
 * Undoes what makes the preview a scrolling island: fixed heights, hidden
 * overflow, cells cut short. Black on white whatever the theme, and the
 * viewer's own controls left out.
 */
const PRINT_CSS = `
html, body { height: auto !important; overflow: visible !important; background: #fff !important; color: #000 !important; }
body { margin: 0; padding: 0; }
body * { overflow: visible !important; max-height: none !important; min-height: 0 !important; }
[data-print-hide] { display: none !important; }
th, td { white-space: normal !important; text-overflow: clip !important; max-width: none !important; position: static !important; }
img { max-width: 100% !important; height: auto !important; }
@page { margin: 12mm; }
`;

let current: HTMLIFrameElement | null = null;

function dropFrame(): void {
  current?.remove();
  current = null;
}

function waitFor(el: HTMLLinkElement | HTMLImageElement): Promise<void> {
  if (el instanceof HTMLImageElement ? el.complete : el.sheet) return Promise.resolve();
  return new Promise((resolve) => {
    el.addEventListener('load', () => resolve(), { once: true });
    el.addEventListener('error', () => resolve(), { once: true });
  });
}

/**
 * Prints `content` (a node of this document, or one built for the purpose) in
 * a frame of its own. The frame stays until the print dialog is closed, or
 * until the next print.
 */
export async function printNode(content: Node, title: string): Promise<void> {
  dropFrame();
  const frame = document.createElement('iframe');
  frame.setAttribute(FRAME_ATTRIBUTE, '');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  current = frame;
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  // A frame with no address keeps its first, empty document: nothing navigates it away.
  if (!win || !doc?.head || !doc.body) { dropFrame(); return; }
  doc.title = title;
  const pending: Promise<void>[] = [];
  for (const sheet of Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))) {
    const copy = doc.importNode(sheet, true) as HTMLLinkElement | HTMLStyleElement;
    doc.head.appendChild(copy);
    if (copy.tagName === 'LINK') pending.push(waitFor(copy as HTMLLinkElement));
  }
  const style = doc.createElement('style');
  style.textContent = PRINT_CSS;
  doc.head.appendChild(style);
  doc.body.appendChild(doc.importNode(content, true));
  for (const img of Array.from(doc.images)) pending.push(waitFor(img));
  await Promise.all(pending);
  if (current !== frame) return;
  win.addEventListener('afterprint', () => { if (current === frame) dropFrame(); }, { once: true });
  win.focus();
  win.print();
}

/** A picture alone on its page. */
export function printImage(url: string, title: string): Promise<void> {
  const img = document.createElement('img');
  img.src = url;
  img.alt = title;
  img.referrerPolicy = 'no-referrer';
  img.style.cssText = 'display:block;margin:0 auto;max-width:100%;';
  return printNode(img, title);
}

/** A PDF the browser's viewer shows in `frame`: its own print, the document's pages. */
export function printFrame(frame: HTMLIFrameElement): boolean {
  try {
    const win = frame.contentWindow;
    if (!win) return false;
    win.focus();
    win.print();
    return true;
  } catch {
    // A viewer that keeps its frame to itself: the caller falls back.
    return false;
  }
}
