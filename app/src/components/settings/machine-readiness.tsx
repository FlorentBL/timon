'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { CommandToRun } from '@/components/command-to-run';
import { t } from '@/lib/i18n';
import {
  actionText, moduleName, READINESS_STATES, readinessFrom, reasonText, type ReadinessItem, type ReadinessState,
} from '@/lib/machine-readiness';

const TITLES: Readonly<Record<ReadinessState, string>> = {
  ok: 'machineReadiness.works',
  limited: 'machineReadiness.limited',
  off: 'machineReadiness.unavailable',
};

/**
 * Settings › System › Installation (GH #126): the daemon's verdicts, the same
 * ones `timon doctor` prints. Read on its own, since the doctor can take
 * seconds; absent with a daemon too old to give them.
 */
export function MachineReadiness(): ReactElement | null {
  const [items, setItems] = useState<ReadinessItem[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch('/api/ui/doctor', { cache: 'no-store' })
      .then(async (response) => (response.ok ? readinessFrom(await response.json()) : null))
      .catch(() => null)
      .then((value) => {
        if (!active) return;
        setItems(value);
        setLoading(false);
      });
    return () => { active = false; };
  }, []);

  if (!loading && !items) return null;

  return (
    <div className="rounded-xl bg-panel/40 px-4 py-3" aria-busy={loading}>
      <h3 className="mb-2 text-[14px] font-semibold tracking-[-0.01em]">{t('machineReadiness.title')}</h3>
      <p className="max-w-[65ch] text-[13px] leading-snug text-muted-foreground">
        {t(loading ? 'machineReadiness.checking' : 'machineReadiness.why')}
      </p>
      {items && READINESS_STATES.map((state) => {
        const group = items.filter((item) => item.state === state);
        if (!group.length) return null;
        return (
          <div key={state} className="space-y-2 pt-3">
            <h4 className="text-[13px] font-medium">{t(TITLES[state])}</h4>
            {state === 'ok'
              ? <p className="text-[13px] text-muted-foreground">{group.map((item) => moduleName(item.id)).join(', ')}</p>
              : group.map((item) => <Verdict key={item.id} item={item} />)}
          </div>
        );
      })}
    </div>
  );
}

function Verdict({ item }: { item: ReadinessItem }): ReactElement {
  return (
    <div className="space-y-1">
      <p className="text-[13px]">{moduleName(item.id)}</p>
      {item.reasons.map((reason, index) => (
        <div key={`${reason.code}-${index}`} className="space-y-1 pl-3">
          <p className="max-w-[65ch] break-words text-[13px] leading-snug text-muted-foreground">{reasonText(reason)}</p>
          {reason.action && (reason.action.command
            ? <CommandToRun command={reason.action.command} />
            : <p className="max-w-[65ch] break-words text-[12px] leading-snug text-muted-foreground">{actionText(reason.action)}</p>)}
        </div>
      ))}
    </div>
  );
}
