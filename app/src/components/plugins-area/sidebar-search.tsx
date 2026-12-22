'use client';

/**
 * The sidebar's search, everywhere in the area: typing leads to the results, or
 * narrows the category on screen. `/` puts the cursor in it.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { t } from '@/lib/i18n';
import { listHref, PLUGINS_HOME, pluginsLocation, readFilters } from '@/lib/plugins-routes';
import { replaceAddress } from './screen-parts';

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

export function SidebarSearch(): ReactElement {
  const router = useRouter();
  const params = useSearchParams();
  const location = pluginsLocation(usePathname());
  const category = location.view === 'category' ? location.category : null;
  const listed = location.view === 'search' || location.view === 'category';
  const current = listed ? params.get('q') ?? '' : '';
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

  const search = (value: string): void => {
    setText(value);
    const href = listHref(category, { ...(listed ? readFilters(params) : {}), q: value });
    if (listed) {
      // Emptied outside a category, there is nothing left to list: another page.
      if (!category && !value) router.replace(PLUGINS_HOME);
      else replaceAddress(href);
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
        placeholder={t('pluginsArea.sidebar.search')}
        aria-label={t('pluginsArea.sidebar.searchLabel')}
        aria-keyshortcuts="/"
        className="h-[38px] w-full rounded-[11px] border border-transparent bg-muted pl-9 pr-9 text-[13.5px] outline-none placeholder:text-muted-foreground focus:border-ring/60 [@media_(pointer:coarse)]:text-[16px] [&::-webkit-search-cancel-button]:hidden"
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
