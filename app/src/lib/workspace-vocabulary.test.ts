/**
 * One word for a group of projects: "workspace", in every language.
 *
 * The interface used to call it a "pole" in some places and a "workspace" in
 * others, and each language had followed with a word of its own. This test
 * keeps the second word from coming back: no message of any language may hold
 * a word of the table below. Each language says "workspace" with the word its
 * glossary gives (`CONTRIBUTING-TRANSLATIONS.md`).
 *
 * Only what a reader sees is checked: keys and argument names (`{pole}`) are
 * identifiers and may keep the former word.
 *
 * `FORMER_WORD` applies to every language, a new one included, unless the
 * language is listed in `OWN_WORDS_ONLY`. `LANGUAGE_WORDS` adds the words a
 * language used for its own translation.
 *
 * French says "workspace" too, the English word, and no longer the translated
 * "espace de travail" that some messages used for it: one term per language.
 *
 * Exceptions, and why:
 * - `pl`: "pole" is the Polish word for a form field ("pole wiadomości") and
 *   starts "polecenie" (a command). Polish is checked on "biegun" alone.
 * - `ko`: "폴" starts "폴더" (a folder), which stays allowed.
 * - `es`, `pt-BR`: "política" is not "polo"; the pattern asks for the whole word.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { discoverLocales, leafKeys, lookup, readLocaleDictionary } from '../../scripts/build-locales.mjs';

// french-ok: the French word this test refuses has to be spelled to be matched.
/** English "pole(s)" and French "pôle(s)", as whole words. */
const FORMER_WORD = /\bp[oô]les?\b/i;

/** Languages where `FORMER_WORD` is an ordinary word of another meaning. */
const OWN_WORDS_ONLY = new Set(['pl']);

const LANGUAGE_WORDS: Record<string, RegExp> = {
  // french-ok: the translated term French gave up for the English word.
  fr: /\bespaces? de travail\b/i,
  de: /\bPol(?:s|es|e|en)?\b/i,
  es: /\bpolos?\b/i,
  it: /\bpol[oi]\b/i,
  'pt-BR': /\bpolos?\b/i,
  nl: /\bpool\b/i,
  pl: /\bbiegun/i,
  ja: /ポール/,
  ko: /폴(?!더)/,
  'zh-CN': /项目组|部门/,
};

/** The forbidden word found in `message` for `tag`, or null. */
function formerWord(tag: string, message: string): string | null {
  // Argument names are identifiers: `{pole}` and `{pole, select, …}` are not text.
  const text = message.replace(/\{\s*\w+\s*(?=[,}])/g, '{');
  const patterns = [OWN_WORDS_ONLY.has(tag) ? null : FORMER_WORD, LANGUAGE_WORDS[tag] ?? null];
  for (const pattern of patterns) {
    const found = pattern?.exec(text);
    if (found) return found[0];
  }
  return null;
}

test('no message of any language calls a workspace by its former word', () => {
  const offences: string[] = [];
  for (const { tag, dir } of discoverLocales()) {
    const dictionary = readLocaleDictionary(dir);
    for (const key of leafKeys(dictionary)) {
      const message = lookup(dictionary, key);
      if (typeof message !== 'string') continue;
      const word = formerWord(tag, message);
      if (word) offences.push(`${tag}: ${key}: "${word}" — say workspace, with the word of this language's glossary`);
    }
  }
  assert.deepEqual(offences, []);
});

test('the check catches the former word of each language', () => {
  const caught: Record<string, string> = {
    en: 'Move project to pole…',
    fr: 'Changer le projet de pôle',
    de: 'Neuer Pol',
    es: 'Nuevo polo',
    it: 'Nessun polo',
    'pt-BR': 'Sem polo',
    nl: 'Geen pool',
    pl: 'Bez bieguna',
    ja: '新しいポール',
    ko: '새 폴',
    'zh-CN': '新建项目组',
    // A language without words of its own is still held to the common word.
    sv: 'New pole',
  };
  for (const [tag, message] of Object.entries(caught)) {
    assert.notEqual(formerWord(tag, message), null, `${tag}: ${message}`);
  }
  // french-ok: French keeps one term, and the translated one counts as a second.
  assert.notEqual(formerWord('fr', 'Fond de l’espace de travail'), null);
});

test('the check leaves identifiers and unrelated words alone', () => {
  const allowed: Array<[string, string]> = [
    ['en', 'Project {project} moved to {pole}'],
    ['en', '{pole, select, none {No workspace} other {Workspace}}'],
    ['pl', 'Wpisz w zaznaczone pole strony…'],
    ['pl', 'Kopiuj polecenie'],
    ['ko', '폴더 선택'],
    ['es', 'Política de privacidad'],
    ['pt-BR', 'Política de privacidade'],
    ['de', 'Richtlinie und Politik'],
  ];
  for (const [tag, message] of allowed) {
    assert.equal(formerWord(tag, message), null, `${tag}: ${message}`);
  }
});
