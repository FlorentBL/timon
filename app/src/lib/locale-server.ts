/**
 * The request's interface language, on the server. Server Components and the
 * client components rendered on the server live in two module graphs with two
 * copies of `i18n.ts`: the root layout applies the locale to the first here,
 * and hands it to `LocaleProvider` for the second and for the browser.
 *
 * `t()` reads a module-level locale, so two requests asking for two languages
 * at the same instant can trade a few strings; a reload fixes it. Accepted:
 * one computer, one reader, one language almost always.
 */
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cookies, headers } from 'next/headers';
import { DEFAULT_LOCALE, isLocaleLoaded, loadLocale, registerLocale, setLocaleLoader, type Dictionary, type Locale } from './i18n';
import { LOCALE_COOKIE, parseLocaleChoice, resolveLocale } from './locale-preference';

/**
 * The server reads the dictionaries `scripts/build-locales.mjs` wrote under
 * `public/locales/` — the files the browser fetches. The server runs from
 * the app's folder (`server.ts` hands Next `process.cwd()`), standalone
 * package included: `build-server.mjs` copies `public/` into it. The tag
 * comes from the generated catalog, never from the request.
 */
function dictionaryPath(tag: Locale): string {
  return join(process.cwd(), 'public', 'locales', `${tag}.json`);
}

setLocaleLoader(async (info) => JSON.parse(await readFile(dictionaryPath(info.tag), 'utf8')) as Dictionary);

/**
 * English, read once when the root layout's module loads: Next may render a
 * page's Server Components while the layout still awaits `applyRequestLocale`,
 * and on the first request after a start they would print keys. A missing
 * file is left to the loader, which reports it with the request.
 */
if (!isLocaleLoaded(DEFAULT_LOCALE)) {
  try {
    registerLocale(DEFAULT_LOCALE, JSON.parse(readFileSync(dictionaryPath(DEFAULT_LOCALE), 'utf8')) as Dictionary);
  } catch {
    // `loadLocale` tries again, asynchronously, for the request.
  }
}

export async function requestLocale(): Promise<Locale> {
  try {
    const cookie = (await cookies()).get(LOCALE_COOKIE)?.value;
    return resolveLocale(parseLocaleChoice(cookie), (await headers()).get('accept-language'));
  } catch {
    // Outside a request (build-time prerender): nothing to negotiate.
    return DEFAULT_LOCALE;
  }
}

/** Resolves the request's locale and switches this module graph to it. */
export async function applyRequestLocale(): Promise<Locale> {
  const locale = await requestLocale();
  await loadLocale(locale);
  return locale;
}
