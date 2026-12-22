/**
 * Newline-delimited reader for a backend's stdout, with a ceiling on how much
 * of an unfinished line it keeps. A tool dumping a huge blob without a '\n'
 * would otherwise grow the buffer until the daemon runs out of heap, taking
 * every live mission with it. A line past the cap is dropped whole, up to its
 * terminating newline, and `onOverflow` fires once for it.
 */

/** Same ceiling as the ACP transport: far above any real stream-json line
 *  (a base64 screenshot is a few MiB), far below a heap-killing one. */
export const DEFAULT_MAX_LINE_CHARS = 16 * 1024 * 1024;

export type LineSplitterOptions = {
  maxLineChars?: number;
  onOverflow?: () => void;
};

const BLOCK_CHARS = 64 * 1024;

type InputChunk = {
  text: string;
  offset: number;
  next?: InputChunk;
};

export function createLineSplitter(
  onLine: (line: string) => void,
  opts: LineSplitterOptions = {},
): (chunk: string) => void {
  const max = opts.maxLineChars ?? DEFAULT_MAX_LINE_CHARS;
  const blocks: string[] = [];
  const fragments: string[] = [];
  let fragmentLength = 0;
  let lineLength = 0;
  // Keep unread input in shared state so callbacks can push or throw mid-chunk.
  let head: InputChunk | undefined;
  let tail: InputChunk | undefined;
  // Inside the tail of a line that already overflowed: skip up to its newline.
  let discarding = false;

  const clearLine = () => {
    blocks.length = 0;
    fragments.length = 0;
    fragmentLength = 0;
    lineLength = 0;
  };

  return (chunk) => {
    // The stream's data event can still supply a Buffer at runtime.
    const input: InputChunk = { text: '' + chunk, offset: 0 };
    if (tail) tail.next = input;
    else head = input;
    tail = input;

    while (head) {
      const { text, offset } = head;
      const nl = text.indexOf('\n', offset);
      if (nl === -1) {
        head = head.next;
        if (!head) tail = undefined;
        if (discarding || offset === text.length) continue;

        const length = text.length - offset;
        lineLength += length;
        if (lineLength > max) continue;
        fragments.push(offset === 0 ? text : text.slice(offset));
        fragmentLength += length;
        // Bound the number of small fragments without copying earlier blocks.
        if (fragmentLength >= BLOCK_CHARS) {
          blocks.push(fragments.join(''));
          fragments.length = 0;
          fragmentLength = 0;
        }
        continue;
      }

      head.offset = nl + 1;
      if (discarding) { discarding = false; continue; }
      if (lineLength + (nl - offset) > max) {
        clearLine();
        opts.onOverflow?.();
        continue;
      }

      let raw = text.slice(offset, nl);
      if (lineLength > 0) {
        blocks.push(fragments.join(''), raw);
        raw = blocks.join('');
        clearLine();
      }
      const line = raw.replace(/\r$/, '');
      if (!line.trim()) continue;
      onLine(line);
    }
    if (lineLength > max) {
      clearLine();
      if (!discarding) {
        discarding = true;
        opts.onOverflow?.();
      }
    }
  };
}
