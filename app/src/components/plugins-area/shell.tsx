'use client';

/**
 * The frame of `/plugins`: the sidebar's island and the content's. The content
 * island is the one scroll of the area: each address keeps its position, given
 * back when the reader comes back to it. Under 900 px the sidebar gives way to
 * a head stuck on top of that scroll (`data-tight` while going down).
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
import { HEAD_FIRST_LINE, PluginsMobileHead } from './mobile-head';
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
  // Where the content stood at the last scroll: which way the reader goes.
  const at = useRef(0);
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
    // A position given back is not the reader going down: the head stays whole.
    const restore = (): void => {
      node.scrollTop = target;
      at.current = node.scrollTop;
      node.removeAttribute('data-tight');
    };
    restore();
    if (target === 0 || Math.abs(node.scrollTop - target) < 1) return;
    // The view is not tall enough yet (a page still being read): again as it grows.
    const observer = new ResizeObserver(() => {
      restore();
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
      <div className="timon-island-backdrop relative z-[1] flex h-full min-h-0 gap-[var(--timon-island-gap)]">
        <PluginsSidebar />
        <AreaFileDrop />
        <div
          ref={content}
          onScroll={(event) => {
            const node = event.currentTarget;
            positions.current.set(shown.current, node.scrollTop);
            // A bounce past either end is not a change of direction.
            const y = Math.max(0, Math.min(node.scrollTop, node.scrollHeight - node.clientHeight));
            if (Math.abs(y - at.current) < 6) return;
            node.toggleAttribute('data-tight', y > at.current && y > HEAD_FIRST_LINE);
            at.current = y;
          }}
          className={`group/scroll timon-island min-h-0 min-w-0 flex-1 ${AREA_SCROLL}`}
          data-testid="plugins-content"
        >
          <PluginsMobileHead />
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
