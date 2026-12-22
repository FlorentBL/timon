/**
 * The search of the Plugins area, over the catalog and what is installed at
 * once: every word typed must be found somewhere, accents and case aside (the
 * daemon's catalog search follows the same rule for the CLI and the agents).
 * The screen also needs where a word was found, to mark it or to say why a
 * plugin comes out when the row does not show it.
 */

export type SearchFields = {
  name: readonly string[];
  description: readonly string[];
  keyword: readonly string[];
  category: readonly string[];
  publisher: readonly string[];
};

export type SearchHit = {
  /** Higher is a better answer: the name before the description, then the rest. */
  score: number;
  /** The words that answered from a field no row shows (a keyword, the id). */
  hidden: string[];
};

export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Words that say what is wanted around it, not what: « read my mail » looks for read and mail. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'my', 'of', 'to', 'for', 'and', 'with', 'on', 'in',
  'mes', 'mon', 'ma', 'les', 'des', 'une', 'un', 'le', 'la', 'de', 'du', 'en', 'que', 'qui', 'quand', 'pour', 'avec', 'sur', 'et', // french-ok: French stop words
]);

export function searchTerms(query: string): string[] {
  const words = fold(query).split(/[^\p{L}\p{N}+#]+/u).filter(Boolean);
  const meant = words.filter((word) => word.length > 1 && !STOP_WORDS.has(word));
  // Nothing but small words typed: they are what is looked for.
  return (meant.length > 0 ? meant : words).map((word) => (word.length > 4 ? word.replace(/s$/, '') : word));
}

/** In the order a word is looked for: what the reader sees first answers. */
const FIELDS = [
  ['name', 9],
  ['description', 4],
  ['keyword', 3],
  ['category', 3],
  ['publisher', 2],
] as const;

export function matchFields(terms: readonly string[], fields: SearchFields): SearchHit | null {
  let score = 0;
  const hidden: string[] = [];
  for (const term of terms) {
    let found = false;
    for (const [field, weight] of FIELDS) {
      const value = fields[field].find((text) => fold(text).includes(term));
      if (value === undefined) continue;
      found = true;
      score += field === 'name' && fold(value).startsWith(term) ? weight + 3 : weight;
      if (field === 'keyword') {
        const word = value.split(/\s+/).find((part) => fold(part).includes(term)) ?? value;
        if (!hidden.includes(word)) hidden.push(word);
      }
      break;
    }
    if (!found) return null;
  }
  return { score, hidden };
}

export type HighlightPart = { text: string; mark: boolean };

/** `text` cut where a searched word stands, so it can be marked as written, accents included. */
export function highlightParts(text: string, terms: readonly string[]): HighlightPart[] {
  // The folded text, and for each of its characters the one of `text` it came from.
  let folded = '';
  const from: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    for (const char of fold(text[index]!)) {
      folded += char;
      from.push(index);
    }
  }
  const marked = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    if (!term) continue;
    for (let at = folded.indexOf(term); at !== -1; at = folded.indexOf(term, at + 1)) {
      const end = at + term.length < from.length ? from[at + term.length]! : text.length;
      marked.fill(true, from[at]!, end);
    }
  }
  const parts: HighlightPart[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const last = parts.at(-1);
    if (last && last.mark === marked[index]) last.text += text[index];
    else parts.push({ text: text[index]!, mark: marked[index]! });
  }
  return parts;
}
