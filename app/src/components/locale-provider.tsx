'use client';

import { lazy, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { preload } from 'react-dom';
import { DEFAULT_LOCALE, isLocaleLoaded, isLocaleReady, loadLocale, localesToLoad, localeUrl, setLocale, type Locale } from '@/lib/i18n';

type ScopeProps = { locale: Locale; children: ReactNode };

/**
 * Set during render, not in an effect: every `t()` below must read the
 * language on its FIRST render, the one that hydrates the server's HTML. On
 * the server this also resets the shared module to the language of the
 * request being rendered.
 */
function LocaleScope({ locale, children }: ScopeProps): ReactElement {
  setLocale(isLocaleLoaded(locale) ? locale : DEFAULT_LOCALE);
  return <>{children}</>;
}

const GATES = new Map<Locale, ComponentType<ScopeProps>>();

/**
 * `React.lazy` around the dictionaries: a tree that hydrates before they
 * arrive keeps the server's HTML (already in the right language) under the
 * nearest Suspense boundary, then hydrates in that language. A dictionary
 * that fails to load leaves the interface in the languages that did (the
 * keys themselves when even English failed) rather than an error screen.
 */
function gateFor(locale: Locale): ComponentType<ScopeProps> {
  let gate = GATES.get(locale);
  if (!gate) {
    gate = lazy(async () => {
      await loadLocale(locale).catch(() => undefined);
      // Loaded: the provider renders without a gate from now on, and one
      // dropped later (`forgetLocale`) gets a new gate that loads it again.
      // A failed load keeps its gate, or every render would fetch once more.
      if (isLocaleReady(locale)) GATES.delete(locale);
      return { default: LocaleScope };
    });
    GATES.set(locale, gate);
  }
  return gate;
}

/**
 * The interface language resolved for this request (`locale-server.ts`). Under a Suspense boundary.
 *
 * English is fetched like any other language, so the browser needs it before
 * it can hydrate. Rendered on the server, the preloads below land in the
 * page's head: the dictionaries download alongside the scripts instead of
 * after them. `crossOrigin` matches the mode and credentials of `fetch()`, or
 * the browser would download each one twice.
 */
export function LocaleProvider({ locale, children }: ScopeProps): ReactElement {
  for (const info of localesToLoad(locale)) preload(localeUrl(info), { as: 'fetch', crossOrigin: 'anonymous' });
  if (isLocaleReady(locale)) return <LocaleScope locale={locale}>{children}</LocaleScope>;
  const Gate = gateFor(locale);
  return <Gate locale={locale}>{children}</Gate>;
}
