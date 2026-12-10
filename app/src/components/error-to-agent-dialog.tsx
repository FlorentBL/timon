'use client';

/**
 * "Ask an agent to fix this" (#236): shows what is about to be handed to an
 * agent, lets the person pick which one, and starts the mission. Nothing is
 * built or sent before the dialog opens, and nothing is sent to an agent
 * before its button is pressed. The packet stays on this machine: the daemon
 * built and masked it, the mission is local.
 *
 * Generic on purpose: it takes an `ErrorReport`, whatever surface raised it.
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  fetchErrorContext, listAgentChoices, startErrorMission, type ErrorContextPacket, type ErrorReport,
} from '@/lib/error-to-agent';
import { chatHref } from '@/lib/chat-island-params';
import { requestNavigation } from '@/lib/navigate-proposals';
import { t } from '@/lib/i18n';

export function ErrorToAgentDialog({ report, onClose }: { report: ErrorReport | null; onClose: () => void }): React.ReactElement {
  const [context, setContext] = useState<{ packet: ErrorContextPacket; prompt: string } | null>(null);
  const [agents, setAgents] = useState<string[]>([]);
  const [agent, setAgent] = useState('');
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    setContext(null);
    setFailed(false);
    if (!report) return;
    let live = true;
    fetchErrorContext(report).then((next) => { if (live) setContext(next); }).catch(() => { if (live) setFailed(true); });
    listAgentChoices().then((choices) => { if (live) { setAgents(choices.agents); setAgent(choices.main ?? choices.agents[0] ?? ''); } }).catch(() => {});
    return () => { live = false; };
  }, [report]);

  const send = async (): Promise<void> => {
    if (!context || !agent) return;
    setSending(true);
    const missionId = await startErrorMission(agent, context.prompt);
    setSending(false);
    if (!missionId) {
      toast.error(t('errorToAgent.startFailed'));
      return;
    }
    onClose();
    requestNavigation(chatHref(agent, missionId));
  };

  const packet = context?.packet;
  return (
    <Dialog open={report !== null} onOpenChange={(next) => { if (!next && !sending) onClose(); }}>
      <DialogContent className="max-h-[min(90vh,720px)] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="text-left">
          <DialogTitle>{t('errorToAgent.title')}</DialogTitle>
          <DialogDescription>{t('errorToAgent.description')}</DialogDescription>
        </DialogHeader>
        {failed && <p className="m-0 text-[13px] text-destructive">{t('errorToAgent.buildFailed')}</p>}
        {!failed && !packet && <p className="m-0 text-[13px] text-muted-foreground">{t('errorToAgent.preparing')}</p>}
        {packet && (
          <div className="flex flex-col gap-3 text-[13px]">
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              <li>{t('errorToAgent.summary.error', { code: packet.error.code })}</li>
              <li>{t('errorToAgent.summary.operation', { operation: packet.operation.name, inputs: Object.keys(packet.operation.inputs).length })}</li>
              <li>{t('errorToAgent.summary.log', { count: packet.daemonLog.length })}</li>
              <li>{t('errorToAgent.summary.environment', { version: packet.environment.timon, os: packet.environment.os })}</li>
            </ul>
            <details className="rounded-md bg-muted/40 px-3 py-2">
              <summary className="cursor-pointer text-muted-foreground">{t('errorToAgent.showAll')}</summary>
              {/* The exact text the agent receives. */}
              <div className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-[12px]">{context.prompt}</div>
            </details>
            <p className="m-0 text-muted-foreground">{t('errorToAgent.local')}</p>
            {agents.length > 0
              ? (
                <label className="flex items-center gap-2">
                  <span>{t('errorToAgent.agent')}</span>
                  <select value={agent} onChange={(e) => setAgent(e.target.value)} className="rounded-md bg-muted/60 px-2 py-1 text-[13px] [@media_(pointer:coarse)]:text-[16px]">
                    {agents.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
              )
              : <p className="m-0 text-destructive">{t('errorToAgent.noAgent')}</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={sending}>{t('errorToAgent.cancel')}</Button>
          <Button size="sm" onClick={() => void send()} disabled={!packet || !agent || sending}>{t('errorToAgent.send')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
