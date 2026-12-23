'use client';

/**
 * The sidebar's search, one for the area: typing leads to the results of the
 * space on screen, or narrows the category on screen. `/` puts the cursor in it.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { t } from '@/lib/i18n';
import {
  browseHref, browseState, connectorsLocation, CONNECTORS_HOME, listHref, PLUGINS_HOME, pluginsLocation, readFilters,
  SKILLS_HOME, skillsLocation, spaceOfPath, spaceSearchHref,
} from '@/lib/plugins-routes';
import { useWorldRights } from './browse';
import { replaceAddress } from './screen-parts';
import { useAreaSources } from './sources';

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

export function SidebarSearch(): ReactElement {
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const { offered } = useAreaSources();
  const rights = useWorldRights();
  const space = spaceOfPath(pathname);
  const skills = space === 'skills';
  // The views whose list the words narrow where it stands.
  const view = space === 'connectors' ? connectorsLocation(pathname).view
    : skills ? skillsLocation(pathname).view
      : pluginsLocation(pathname).view;
  const listed = view === 'search' || (space === 'plugins' && view === 'category');
  // Words typed from a type or a domain stay within it; from anywhere else they search everything.
  const scoped = listed || (space === 'connectors' && view === 'category');
  const current = listed ? params.get('q') ?? '' : '';
  const state = browseState(pathname, params);
  // With one space only, "everywhere" would promise what is not there.
  const everywhere = offered.length > 1;
  const [text, setText] = useState(current);
  const input = useRef<HTMLInputElement>(null);
  // The results' address was asked for and is not shown yet: the next keys replace it.
  const leaving = useRef(false);

  useEffect(() => {
    if (listed) leaving.current = false;
    // The field holds what is being typed; the address wins once the reader left it.
    if (document.activeElement !== input.current) setText(current);
  }, [current, listed]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /** Where these words are listed, within the type and the domain on screen. */
  const hrefOf = (value: string): string => {
    if (skills) return spaceSearchHref('skills', value);
    const type = rights.plugins ? (scoped ? state.type : null) : 'mcp';
    const domain = scoped ? state.domain : null;
    // The connectors' list keeps its own addresses: only the plugins' one holds the other filters.
    if (type === 'mcp') return browseHref({ type, domain, q: value });
    return listHref(domain, { ...(listed ? readFilters(params) : {}), type, q: value });
  };

  const search = (value: string): void => {
    setText(value);
    const href = hrefOf(value);
    if (listed) {
      // Emptied with neither a domain nor a type, there is nothing left to list: the home.
      const home = skills ? SKILLS_HOME : !rights.plugins || state.type === 'mcp' ? CONNECTORS_HOME : PLUGINS_HOME;
      const nothing = !value && (skills || (!state.domain && (!state.type || state.type === 'mcp')));
      if (nothing) router.replace(home);
      else if (new URL(href, 'http://area').pathname === pathname) replaceAddress(href);
      else router.replace(href);
      return;
    }
    if (!value) return;
    if (leaving.current) router.replace(href);
    else router.push(href);
    leaving.current = true;
  };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        ref={input}
        type="search"
        value={text}
        maxLength={100}
        onChange={(event) => search(event.target.value)}
        placeholder={t(everywhere ? 'pluginsArea.sidebar.searchEverywhere' : 'pluginsArea.sidebar.search')}
        aria-label={t(everywhere ? 'pluginsArea.sidebar.searchEverywhereLabel' : `pluginsArea.sidebar.searchLabels.${space}`)}
        aria-keyshortcuts="/"
        className="h-[38px] w-full rounded-[11px] border border-transparent bg-field pl-9 pr-9 text-[13.5px] outline-none placeholder:text-muted-foreground focus:border-ring/60 [@media_(pointer:coarse)]:text-[16px] [&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <button
          type="button"
          onClick={() => { search(''); input.current?.focus(); }}
          aria-label={t('pluginsArea.sidebar.clear')}
          title={t('pluginsArea.sidebar.clear')}
          className="absolute right-1.5 top-1/2 grid h-[26px] w-[26px] -translate-y-1/2 place-items-center rounded-lg text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}
