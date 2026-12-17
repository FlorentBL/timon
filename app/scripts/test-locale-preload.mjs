/**
 * Test preload (package.json `timonTests.imports`): English registered from
 * its sources before any test file loads, as the browser and the server have
 * it before the first render (`LocaleProvider`, `locale-server.ts`). English
 * no longer ships inside the app's bundle, and most tests render a screen and
 * read its English text without loading anything.
 *
 * A test that needs English absent calls `forgetLocale('en')` (`i18n.ts`).
 */
import { join } from 'node:path';
import { DEFAULT_PATHS, SOURCE_LOCALE, readLocaleDictionary } from './build-locales.mjs';
import { isLocaleLoaded, registerLocale } from '../src/lib/i18n.ts';

if (!isLocaleLoaded(SOURCE_LOCALE)) registerLocale(SOURCE_LOCALE, readLocaleDictionary(join(DEFAULT_PATHS.sourceDir, SOURCE_LOCALE)));
