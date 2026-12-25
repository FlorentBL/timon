/**
 * The catalog's local search: every word typed must be found somewhere, accents
 * and case aside, and each one says where it was found, so the screen can tell
 * why a plugin comes out.
 */

/** In the order a word is looked for: the field the person sees first answers. */
export const MATCH_FIELDS = ['name', 'description', 'keyword', 'category', 'publisher'] as const;
export type CatalogMatchField = (typeof MATCH_FIELDS)[number];
/** `word` is what the field holds (accents and case kept); a category's is its slug. */
export type CatalogMatch = { field: CatalogMatchField; word: string };
export type SearchFields = Record<CatalogMatchField, readonly string[]>;

export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function searchWords(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/** Fields whose values are sentences: the word answered, not the whole text. */
const PROSE: ReadonlySet<CatalogMatchField> = new Set(['name', 'description', 'publisher']);

function bare(token: string): string {
  return token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}+#]+$/gu, '');
}

function find(word: string, fields: SearchFields): CatalogMatch | null {
  for (const field of MATCH_FIELDS) {
    for (const value of fields[field]) {
      const candidates = PROSE.has(field) ? value.split(/\s+/) : [value];
      const hit = candidates.find((candidate) => fold(candidate).includes(word));
      if (hit === undefined) continue;
      // An elided article ("d'avancement") is not part of the word found.
      const part = PROSE.has(field) ? hit.split(/['’]/).find((piece) => fold(piece).includes(word)) ?? hit : hit;
      return { field, word: bare(part) || part };
    }
  }
  return null;
}

/** One match per word, in the order typed; `null` when a word is found nowhere. */
export function matchWords(words: readonly string[], fields: SearchFields): CatalogMatch[] | null {
  const out: CatalogMatch[] = [];
  for (const word of words) {
    const match = find(word, fields);
    if (!match) return null;
    out.push(match);
  }
  return out;
}
