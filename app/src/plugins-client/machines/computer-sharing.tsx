'use client';

/**
 * Settings → Machines, under each machine: share THIS computer's computer use with that machine.
 *
 * Off by default. A person of this computer turns it on, then lists the agents of that machine that may
 * control this screen, each with the applications it may drive and a mode per application. The agent's own
 * list on its machine still applies: the stricter of the two wins. An agent the list does not name is
 * refused; it leaves a request here, which this person allows or refuses (the card below the switch).
 * The daemon writes every change; nothing here decides on its own.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { ExcludedAppsDialog } from '@/components/agent-editor/computer-use-all-apps';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import { DEFAULT_EXCLUDED_APPS, computerAppMode, type AllowedApp, type ComputerAppMode } from '@/lib/computer-use';
import type { FleetMachine } from '@/lib/machines/fleet';
import {
  answerConsentRequest, fetchConsentRequests, fetchSharingPolicy, saveSharingPolicy, withAgentAllApps, withAgentApps, withoutAgent,
  type ConsentRequest, type SharingPolicy,
} from '@/lib/machines/computer-sharing';

const POLL_MS = 5_000;
const INPUT = 'h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[12px] [@media_(pointer:coarse)]:text-[16px]';

const MODE_LABELS: Record<ComputerAppMode, string> = {
  foreground: 'machines.sharing.modeForeground', virtual: 'machines.sharing.modeVirtual', background: 'machines.sharing.modeBackground',
};
const modeLabel = (mode: ComputerAppMode): string => t(MODE_LABELS[mode] ?? MODE_LABELS.foreground);

/** "Notes (foreground), Mail (background)", or the plain "this computer" when it only asked to be let in. */
export function requestTarget(apps: readonly AllowedApp[], allApps = false): string {
  if (allApps) return t('machines.sharing.requestAllApps');
  return apps.length ? apps.map((entry) => `${entry.app} (${modeLabel(entry.mode)})`).join(', ') : t('machines.sharing.requestNoApp');
}

function AgentRow({ agent, apps, allApps, excluded, onApps, onAllApps, onRemove, disabled }: {
  agent: string;
  apps: AllowedApp[];
  allApps: boolean;
  excluded: readonly string[];
  onApps: (next: AllowedApp[]) => void;
  onAllApps: (next: { on: boolean; excluded?: string[] }) => void;
  onRemove: () => void;
  disabled: boolean;
}): ReactElement {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = text.trim();
    if (!name || apps.some((entry) => entry.app.toLowerCase() === name.toLowerCase())) { setText(''); return; }
    onApps([...apps, { app: name, mode: 'foreground' }]);
    setText('');
  };
  return (
    <li data-computer-sharing-agent={agent} className="space-y-1.5 rounded-md bg-muted/40 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[12.5px] font-medium">{agent}</span>
        <Button type="button" size="sm" variant="ghost" className="h-6 text-[11.5px] text-destructive" disabled={disabled} onClick={onRemove}>
          {t('machines.sharing.removeAgent')}
        </Button>
      </div>
      <div data-computer-sharing-all-apps={allApps ? 'on' : 'off'} className="space-y-1">
        <label className="flex items-center gap-2 text-[12px]">
          <Switch checked={allApps} disabled={disabled} onCheckedChange={(on) => onAllApps({ on })} aria-label={t('machines.sharing.allApps', { agent })} data-computer-sharing-all-apps-switch />
          <span>{t('machines.sharing.allAppsLabel')}</span>
        </label>
        {allApps && (
          <>
            <p className="text-[11.5px] text-muted-foreground">{t('machines.sharing.allAppsWarning')}</p>
            <div className="flex items-center gap-2 text-[11.5px]">
              <span className="min-w-0 flex-1" data-computer-sharing-excluded-count>{t('machines.sharing.excludedCount', { count: excluded.length })}</span>
              <Button type="button" size="sm" variant="outline" className="h-6 text-[11.5px]" disabled={disabled} onClick={() => setEditing(true)} data-computer-sharing-excluded-edit>
                {t('machines.sharing.excludedEdit')}
              </Button>
            </div>
          </>
        )}
      </div>
      {editing && (
        <ExcludedAppsDialog
          initial={excluded}
          onCancel={() => setEditing(false)}
          onSave={(next) => { onAllApps({ on: true, excluded: next }); setEditing(false); }}
        />
      )}
      {apps.length === 0 && !allApps && <p className="text-[11.5px] text-muted-foreground">{t('machines.sharing.noApps')}</p>}
      <ul className="space-y-1">
        {apps.map((entry) => (
          <li key={entry.app.toLowerCase()} data-computer-sharing-app className="flex items-center gap-2 text-[12px]">
            <span className="min-w-0 flex-1 truncate">{entry.app}</span>
            <select
              aria-label={t('machines.sharing.modeFor', { app: entry.app })}
              className="h-6 rounded-md border border-border bg-background px-1 text-[11.5px] [@media_(pointer:coarse)]:text-[16px]"
              value={entry.mode}
              disabled={disabled}
              onChange={(event) => onApps(apps.map((other) => (other === entry ? { app: entry.app, mode: computerAppMode(event.target.value) } : other)))}
            >
              <option value="foreground">{modeLabel('foreground')}</option>
              <option value="virtual">{modeLabel('virtual')}</option>
              <option value="background">{modeLabel('background')}</option>
            </select>
            <button
              type="button"
              aria-label={t('machines.sharing.removeApp', { app: entry.app })}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              disabled={disabled}
              onClick={() => onApps(apps.filter((other) => other !== entry))}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex items-center gap-2">
        <input className={INPUT} aria-label={t('machines.sharing.addAppLabel', { agent })} placeholder={t('machines.sharing.addAppPlaceholder')} maxLength={200} value={text} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" size="sm" variant="outline" className="h-7 text-[12px]" disabled={disabled || text.trim() === ''}>{t('machines.sharing.addApp')}</Button>
      </form>
    </li>
  );
}

export function ComputerSharingView({
  machineName, policy, requests, busy, onShare, onPolicy, onAnswer,
}: {
  machineName: string;
  policy: SharingPolicy;
  requests: ConsentRequest[];
  busy: boolean;
  onShare: (share: boolean) => void;
  onPolicy: (next: SharingPolicy) => void;
  onAnswer: (request: ConsentRequest, decision: 'allow' | 'refuse') => void;
}): ReactElement {
  const [agentText, setAgentText] = useState('');
  const addAgent = (event: FormEvent) => {
    event.preventDefault();
    const name = agentText.trim();
    setAgentText('');
    if (!name || policy.agents.some((entry) => entry.agent === name)) return;
    onPolicy(withAgentApps(policy, name, []));
  };
  return (
    <div data-computer-sharing className="space-y-2 rounded-md bg-background/60 px-3 py-2.5">
      <label className="flex items-start gap-3">
        <Switch checked={policy.share} disabled={busy} onCheckedChange={onShare} aria-label={t('machines.sharing.switch', { name: machineName })} data-computer-sharing-switch />
        <span className="leading-snug">
          <span className="block text-[12.5px] font-medium">{t('machines.sharing.switch', { name: machineName })}</span>
          <span className="block text-[11.5px] text-muted-foreground">{t('machines.sharing.hint', { name: machineName })}</span>
        </span>
      </label>

      {requests.map((request) => (
        <div key={request.id} data-computer-request role="group" aria-label={t('machines.sharing.requestBadge')} className="space-y-1.5 rounded-md bg-primary/10 px-3 py-2">
          <p className="text-[12.5px] leading-snug">{t('machines.sharing.request', { agent: request.agent, machine: machineName, apps: requestTarget(request.apps, request.allApps === true) })}</p>
          <p className="text-[11.5px] text-muted-foreground">{t('machines.sharing.requestHint')}</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" className="h-7 text-[12px]" disabled={busy} onClick={() => onAnswer(request, 'allow')} data-computer-request-allow>{t('machines.sharing.allow')}</Button>
            <Button type="button" size="sm" variant="outline" className="h-7 text-[12px]" disabled={busy} onClick={() => onAnswer(request, 'refuse')} data-computer-request-refuse>{t('machines.sharing.refuse')}</Button>
          </div>
        </div>
      ))}

      {(policy.share || policy.agents.length > 0) && (
        <div className="space-y-1.5">
          <h4 className="text-[12px] font-medium">{t('machines.sharing.agentsTitle', { name: machineName })}</h4>
          <p className="text-[11.5px] text-muted-foreground">{t('machines.sharing.agentsHint', { name: machineName })}</p>
          {policy.agents.length === 0 && <p className="text-[11.5px] text-muted-foreground" data-computer-sharing-empty>{t('machines.sharing.noAgents')}</p>}
          <ul className="space-y-1.5">
            {policy.agents.map((entry) => (
              <AgentRow
                key={entry.agent}
                agent={entry.agent}
                apps={entry.apps}
                allApps={entry.allApps === true}
                excluded={entry.excludedApps ?? DEFAULT_EXCLUDED_APPS}
                disabled={busy}
                onApps={(next) => onPolicy(withAgentApps(policy, entry.agent, next))}
                onAllApps={(next) => onPolicy(withAgentAllApps(policy, entry.agent, next))}
                onRemove={() => onPolicy(withoutAgent(policy, entry.agent))}
              />
            ))}
          </ul>
          <form onSubmit={addAgent} className="flex items-center gap-2">
            <input className={INPUT} aria-label={t('machines.sharing.addAgentLabel')} placeholder={t('machines.sharing.addAgentPlaceholder')} maxLength={200} value={agentText} onChange={(event) => setAgentText(event.target.value)} />
            <Button type="submit" size="sm" variant="outline" className="h-7 text-[12px]" disabled={busy || agentText.trim() === ''}>{t('machines.sharing.addAgent')}</Button>
          </form>
        </div>
      )}
    </div>
  );
}

/** One machine's sharing: reads its policy and requests, writes the policy on every change. */
export function ComputerSharing({ machine }: { machine: FleetMachine }): ReactElement | null {
  const [policy, setPolicy] = useState<SharingPolicy | null>(null);
  const [requests, setRequests] = useState<ConsentRequest[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (first: boolean) => {
      const [nextPolicy, nextRequests] = document.visibilityState === 'hidden' && !first
        ? [null, null]
        : await Promise.all([first ? fetchSharingPolicy(machine.id) : Promise.resolve(null), fetchConsentRequests(machine.id)]);
      if (cancelled) return;
      if (nextPolicy) setPolicy(nextPolicy);
      if (nextRequests) setRequests(nextRequests);
      timer = setTimeout(() => void tick(false), POLL_MS);
    };
    void tick(true);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [machine.id]);

  const save = useCallback(async (next: SharingPolicy) => {
    setBusy(true);
    const saved = await saveSharingPolicy(machine.id, next);
    setBusy(false);
    if (!saved) { toast.error(t('machines.sharing.saveFailed')); return; }
    setPolicy(saved);
  }, [machine.id]);

  const answer = useCallback(async (request: ConsentRequest, decision: 'allow' | 'refuse') => {
    setBusy(true);
    const saved = await answerConsentRequest(machine.id, request.id, decision);
    setBusy(false);
    if (!saved) { toast.error(t('machines.sharing.answerFailed')); setRequests(await fetchConsentRequests(machine.id) ?? []); return; }
    setPolicy(saved);
    setRequests((current) => current.filter((other) => other.id !== request.id));
    toast.success(t(decision === 'allow' ? 'machines.sharing.allowed' : 'machines.sharing.refused', { agent: request.agent }));
  }, [machine.id]);

  // Until the policy is read the switch would lie (off), and a failed read must not offer to overwrite it.
  if (policy === null) return null;
  return (
    <ComputerSharingView
      machineName={machine.name}
      policy={policy}
      requests={requests}
      busy={busy}
      onShare={(share) => void save({ ...policy, share })}
      onPolicy={(next) => void save(next)}
      onAnswer={(request, decision) => void answer(request, decision)}
    />
  );
}
