'use client';

/**
 * The frame of `/plugins`: the sidebar's island and the content's. The content
 * island is the one scroll of the area: each address keeps its position, given
 * back when the reader comes back to it.
 */
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AREA_SPACES, offeredSpaces, spaceGranted } from '@/lib/area-spaces';
import { useCapabilities } from '@/lib/capabilities';
import { SPACE_HOMES, spaceOfPath } from '@/lib/plugins-routes';
import { AreaNavProvider, type AreaNav } from './area-nav';
import { AREA_SCROLL } from './column';
import { AreaFileDrop } from './file-drop';
import { AreaHead } from './head';
import { AreaPending } from './pending';
import { visit, type Trail } from './trail';
import { PluginsSidebar } from './sidebar';

export function PluginsShell({ children }: { children: ReactNode }): ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const address = `${pathname}?${params.toString()}`;
  const content = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const shown = useRef(address);
  // The next address was reached with the browser's back or forward.
  const popped = useRef(false);
  const trail = useRef<Trail>([pathname]);
  const [previous, setPrevious] = useState<string | null>(null);

  useEffect(() => {
    const onPop = (): void => { popped.current = true; };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    trail.current = visit(trail.current, pathname);
    setPrevious(trail.current.at(-2) ?? null);
  }, [pathname]);

  useLayoutEffect(() => {
    shown.current = address;
    const node = content.current;
    if (!node) return;
    const target = popped.current ? positions.current.get(address) ?? 0 : 0;
    popped.current = false;
    node.scrollTop = target;
    if (target === 0 || Math.abs(node.scrollTop - target) < 1) return;
    // The view is not tall enough yet (a page still being read): again as it grows.
    const observer = new ResizeObserver(() => {
      node.scrollTop = target;
      if (Math.abs(node.scrollTop - target) < 1) observer.disconnect();
    });
    for (const child of Array.from(node.children)) observer.observe(child);
    const timer = setTimeout(() => observer.disconnect(), 3000);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [address]);

  // A space home the viewer may not see (the menu leads to `/plugins`): theirs.
  const caps = useCapabilities();
  useEffect(() => {
    if (!caps) return;
    const space = AREA_SPACES.find((candidate) => SPACE_HOMES[candidate] === pathname);
    if (!space || spaceGranted(caps, space)) return;
    const first = offeredSpaces(caps)[0];
    if (first) router.replace(SPACE_HOMES[first]);
  }, [caps, pathname, router]);

  const home = SPACE_HOMES[spaceOfPath(pathname)];
  const back = useCallback(() => {
    if (trail.current.length > 1) router.back();
    else router.push(home);
  }, [router, home]);
  const nav = useMemo<AreaNav>(() => ({ previous, back }), [previous, back]);

  return (
    <AreaNavProvider value={nav}>
      <div className="timon-island-backdrop relative z-[1] flex h-full min-h-0 gap-[var(--timon-island-gap)] max-[900px]:flex-col">
        <PluginsSidebar />
        <AreaFileDrop />
        <div
          ref={content}
          onScroll={(event) => { positions.current.set(shown.current, event.currentTarget.scrollTop); }}
          className={`timon-island min-h-0 min-w-0 flex-1 ${AREA_SCROLL}`}
          data-testid="plugins-content"
        >
          <AreaHead />
          {/* One element whatever the view holds, so the scroll restoration
              above sees it grow once a pending view arrives. */}
          <div>
            <Suspense fallback={<AreaPending />}>{children}</Suspense>
          </div>
        </div>
      </div>
    </AreaNavProvider>
  );
}
