/**
 * Find in the file preview: the matches of a query in the text a preview put
 * on screen (an Office document read in the browser). Ranges over the DOM
 * the readers built, so nothing is rewritten: React keeps its nodes, and the
 * matches are painted with the CSS Custom Highlight API where it exists.
 */

/** Elements whose text is one block: a match never runs from one into the next. */
const BLOCK = 'p,li,td,th,tr,h1,h2,h3,h4,h5,h6,section,div';
/** Never a character of a folded query: what separates two blocks. */
const BLOCK_BREAK = '\u0000';

export const FIND_HIGHLIGHT = 'timon-preview-find';
export const FIND_CURRENT_HIGHLIGHT = 'timon-preview-find-current';

/**
 * Case and accents set aside, one UTF-16 unit for one unit so an offset in the
 * folded text is the offset in the node: `é` finds `E`, `ß` stays `ß`.
 */
export function foldForFind(text: string): string {
  let out = '';
  for (const ch of text) {
    if (ch.length !== 1) { out += ch; continue; }
    const base = ch.toLowerCase().normalize('NFD')[0] ?? ch;
    out += base.length === 1 ? base : ch;
  }
  return out;
}

/** Start offsets of `needle` in `haystack`, without overlap. Both already folded. */
export function matchOffsets(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const found: number[] = [];
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) found.push(at);
  return found;
}

type Piece = { node: Text; start: number };

/**
 * The ranges of `query` in the text under `root`. A word a document split over
 * several runs (`<span>Bud</span><span>get</span>`) is found; two cells side by
 * side are not one word. What sits under `[data-find-skip]` (row numbers, the
 * sheet tabs, the viewer's own notes) is not searched.
 */
export function findInElement(root: Element, query: string): Range[] {
  const needle = foldForFind(query.replaceAll(BLOCK_BREAK, '').trim());
  if (!needle) return [];
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const pieces: Piece[] = [];
  let text = '';
  let lastBlock: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const t = node as Text;
    const parent = t.parentElement;
    if (!t.data || !parent || parent.closest('[data-find-skip]')) continue;
    const block = parent.closest(BLOCK);
    if (pieces.length > 0 && block !== lastBlock) text += BLOCK_BREAK;
    lastBlock = block;
    pieces.push({ node: t, start: text.length });
    text += foldForFind(t.data);
  }
  const locate = (offset: number, end: boolean): { node: Text; offset: number } => {
    // The last piece that starts at or before `offset` (before it, for an end on a boundary).
    let lo = 0;
    let hi = pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (end ? pieces[mid]!.start < offset : pieces[mid]!.start <= offset) lo = mid;
      else hi = mid - 1;
    }
    const piece = pieces[lo]!;
    return { node: piece.node, offset: offset - piece.start };
  };
  return matchOffsets(text, needle).map((at) => {
    const from = locate(at, false);
    const to = locate(at + needle.length, true);
    const range = doc.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    return range;
  });
}

function highlightApi(): { registry: Map<string, Highlight>; Highlight: typeof Highlight } | null {
  // Chromium 105+, Safari 17.2+, Firefox 140+; jsdom has none.
  if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return null;
  // The registry is map-like; the DOM typings here leave its Map methods out.
  return { registry: CSS.highlights as unknown as Map<string, Highlight>, Highlight };
}

/** Paints every match, and the current one apart. A browser without the API shows the count and scrolls only. */
export function paintMatches(ranges: readonly Range[], current: number): void {
  const api = highlightApi();
  if (!api) return;
  if (ranges.length === 0) { clearMatches(); return; }
  api.registry.set(FIND_HIGHLIGHT, new api.Highlight(...ranges.filter((_, i) => i !== current)));
  const active = ranges[current];
  if (active) api.registry.set(FIND_CURRENT_HIGHLIGHT, new api.Highlight(active));
  else api.registry.delete(FIND_CURRENT_HIGHLIGHT);
}

/**
 * Paints under names several searches may share at once (one per open chat):
 * each painter adds and takes away its own ranges only.
 */
export function createPainter(name: string, currentName: string): { paint(ranges: readonly Range[], current: Range | null): void; clear(): void } {
  let mine: Array<[string, Range]> = [];
  const clear = () => {
    const api = highlightApi();
    for (const [key, range] of mine) {
      const highlight = api?.registry.get(key) as unknown as Set<Range> | undefined;
      highlight?.delete(range);
      if (highlight && highlight.size === 0) api?.registry.delete(key);
    }
    mine = [];
  };
  return {
    clear,
    paint(ranges, current) {
      clear();
      const api = highlightApi();
      if (!api) return;
      for (const range of ranges) {
        const key = range === current ? currentName : name;
        let highlight = api.registry.get(key);
        if (!highlight) { highlight = new api.Highlight(); api.registry.set(key, highlight); }
        // Set-like too; the typings leave that out as well.
        (highlight as unknown as Set<Range>).add(range);
        mine.push([key, range]);
      }
    },
  };
}

export function clearMatches(): void {
  const api = highlightApi();
  api?.registry.delete(FIND_HIGHLIGHT);
  api?.registry.delete(FIND_CURRENT_HIGHLIGHT);
}

/** Brings a match into view inside its scrolling area. */
export function revealMatch(range: Range): void {
  const el = range.startContainer.parentElement;
  // A reply folded away (`<details>`) is opened on the way.
  for (let d = el?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'nearest' });
}

/** The next index, wrapping around at both ends. */
export function stepMatch(current: number, total: number, direction: 1 | -1): number {
  if (total === 0) return -1;
  return ((current < 0 ? (direction === 1 ? -1 : 0) : current) + direction + total) % total;
}
