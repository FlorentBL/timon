'use client';

/**
 * Plugins | Connectors | Skills, at the head of the sidebar. Links, since each
 * space has its address; while words are searched each shows its count and
 * leads to its own results. One space only: its name stands there instead.
 */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { AREA_SPACES, spaceGranted, type AreaSpace } from '@/lib/area-spaces';
import { useCapabilities } from '@/lib/capabilities';
import { t } from '@/lib/i18n';
import { SPACE_HOMES, spaceSearchHref } from '@/lib/plugins-routes';
import { useAreaMatches } from './search';
import { useAreaSources } from './sources';

export function spaceName(space: AreaSpace): string {
  return t(`nav.${space}`);
}

export function SpaceSwitch({ space }: { space: AreaSpace }): ReactElement {
  const caps = useCapabilities();
  const { offered } = useAreaSources();
  const matches = useAreaMatches();
  // A space whose entry is hidden stays in the switch while the reader is on it.
  const shown = AREA_SPACES.filter((other) => offered.includes(other) || (other === space && spaceGranted(caps, other)));

  if (shown.length < 2) {
    return <h2 className="m-0 px-2.5 pb-3 text-[17px] font-semibold max-[900px]:sr-only">{spaceName(space)}</h2>;
  }
  return (
    <nav aria-label={t('pluginsArea.spaces.label')} className="mb-2.5 flex shrink-0 gap-[3px] rounded-[14px] bg-muted p-1 max-[900px]:mb-1.5">
      {shown.map((other) => {
        const count = matches.q ? matches[other].length : 0;
        return (
          <Link
            key={other}
            href={matches.q ? spaceSearchHref(other, matches.q) : SPACE_HOMES[other]}
            aria-current={other === space ? 'page' : undefined}
            className="flex h-[34px] min-w-0 flex-auto items-center justify-center gap-1 rounded-[10px] px-1 text-[12.5px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-sm"
          >
            <span className="truncate">{spaceName(other)}</span>
            {count > 0 && <span className="text-[11px] tabular-nums opacity-75">{count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
