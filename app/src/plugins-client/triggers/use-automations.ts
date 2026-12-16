'use client';

/**
 * The Triggers page's data: the routines and the triggers, read together and
 * polled, and the last line of each journal (what "needs a look" rests on),
 * read less often: one request per automation.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { requestJson, triggerApi, TRIGGERS_API } from './api';
import { mergeAutomations, type Automation, type LastDelivery, type RoutineRow } from './automations';
import type { Delivery, TriggerPublic } from './model';

export type AutomationsState =
  | { kind: 'loading' }
  | { kind: 'forbidden' }
  | { kind: 'failed'; error: string }
  | { kind: 'ready'; items: Automation[] };

const POLL_MS = 15_000;
/** The journals are read on every fourth poll, and after every change made from the page. */
const JOURNAL_EVERY = 4;

export function useAutomations(modules: { routines: boolean; triggers: boolean }): {
  state: AutomationsState;
  reload: () => Promise<void>;
} {
  const [state, setState] = useState<AutomationsState>({ kind: 'loading' });
  const last = useRef<Map<string, LastDelivery>>(new Map());
  const polls = useRef(0);

  const read = useCallback(async (journals: boolean) => {
    const [routines, triggers] = await Promise.all([
      modules.routines ? requestJson<{ routines?: RoutineRow[] }>('GET', '/api/ui/routines') : Promise.resolve(null),
      modules.triggers ? requestJson<{ triggers?: TriggerPublic[] }>('GET', TRIGGERS_API) : Promise.resolve(null),
    ]);
    const refused = [routines, triggers].find((res) => res && !res.ok);
    if (refused && !refused.ok) {
      setState(refused.status === 403 ? { kind: 'forbidden' } : { kind: 'failed', error: refused.error });
      return;
    }
    const routineRows = routines?.ok ? routines.data.routines ?? [] : null;
    const triggerRows = triggers?.ok ? triggers.data.triggers ?? [] : null;
    if (journals && triggerRows) {
      const lines = await Promise.all(triggerRows.map(async (trigger) => {
        const res = await requestJson<{ deliveries?: Delivery[] }>('GET', `${triggerApi(trigger.id, 'deliveries')}?limit=1`);
        const row = res.ok ? res.data.deliveries?.[0] : undefined;
        return [trigger.id, row ? { at: row.at, status: row.status, reason: row.reason } : null] as const;
      }));
      last.current = new Map(lines.filter((line): line is readonly [string, LastDelivery] => line[1] !== null));
    }
    setState({ kind: 'ready', items: mergeAutomations(routineRows, triggerRows, last.current) });
  }, [modules.routines, modules.triggers]);

  const reload = useCallback(() => read(true), [read]);

  useEffect(() => {
    polls.current = 0;
    void read(true);
    const id = setInterval(() => {
      polls.current += 1;
      void read(polls.current % JOURNAL_EVERY === 0);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [read]);

  return { state, reload };
}
