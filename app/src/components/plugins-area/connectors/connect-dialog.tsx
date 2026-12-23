'use client';

/**
 * Connecting a connector of the catalogue: its key when it takes one, then "Who
 * can use it?". Nothing is created before the person confirms. The key stays
 * in this dialog and in the body of the one request that sends it.
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { AppIcon } from '@/components/app-card/app-card';
import type { AppCardApp } from '@/components/app-card/app-card-context';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { AgentLines } from './agent-picker';
import { fetchAgents } from './api';
import { assignable, type AgentRef } from './model';

export type ConnectRequest = {
  app: AppCardApp;
  /** The entry signs in with a key that was not given yet. */
  needsKey: boolean;
  /** Ask who can use it: the first connection, by a person who manages agents. */
  withAgents: boolean;
};

export type ConnectAnswer = {
  key?: string;
  grant: { shown: string[]; chosen: ReadonlySet<string> } | null;
};

/** How the connection goes, said under the title. */
function how(app: AppCardApp): string {
  if (app.auth.type === 'oauth') return t('connectorsSpace.connect.oauth', { publisher: app.publisher });
  return app.auth.type === 'key' ? t('apps.details.keyKept') : t('apps.details.noAccount');
}

export function ConnectDialog({ request, onAnswer, onCloseAutoFocus }: {
  request: ConnectRequest;
  onAnswer: (answer: ConnectAnswer | null) => void;
  /** Where focus goes when the question closes: it has no trigger of its own (`useReturnFocus`). */
  onCloseAutoFocus?: (event: Event) => void;
}): ReactElement {
  const { app, needsKey, withAgents } = request;
  const [agents, setAgents] = useState<AgentRef[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [key, setKey] = useState('');

  useEffect(() => {
    if (!withAgents) return;
    void fetchAgents().then((list) => setAgents(assignable(list)), () => setFailed(true));
  }, [withAgents]);

  const toggle = (name: string, on: boolean): void => setChosen((current) => {
    const next = new Set(current);
    if (on) next.add(name); else next.delete(name);
    return next;
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (needsKey && !key.trim()) return;
    onAnswer({
      ...(needsKey ? { key: key.trim() } : {}),
      grant: agents && withAgents ? { shown: agents.map((agent) => agent.name), chosen } : null,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onAnswer(null); }}>
      <DialogContent className="max-h-[88vh] max-w-md overflow-y-auto" data-connect-dialog={app.mcpId} onCloseAutoFocus={onCloseAutoFocus}>
        <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
          <DialogHeader className="flex-row items-center gap-3 space-y-0 pr-6 text-left">
            <AppIcon icon={app.icon} size="lg" />
            <div className="min-w-0 flex-1">
              <DialogTitle className="break-words">{t('connectorsSpace.connect.title', { name: app.name })}</DialogTitle>
              <DialogDescription className="mt-0.5 text-[13px]">{how(app)}</DialogDescription>
            </div>
          </DialogHeader>
          {needsKey && app.auth.type === 'key' && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`connect-key-${app.slug}`} className="text-[13px] font-medium">{app.auth.label}</label>
              <Input
                id={`connect-key-${app.slug}`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                onChange={(event) => setKey(event.target.value)}
              />
              <a href={app.auth.helpUrl} target="_blank" rel="noopener noreferrer" className="self-start text-[12.5px] underline underline-offset-2">
                {t('apps.details.getKey')}
              </a>
            </div>
          )}
          {withAgents && (
            <fieldset className="m-0 min-w-0 border-0 p-0">
              <legend className="p-0 text-[13px] font-medium text-muted-foreground">{t('connectorsSpace.agents.who')}</legend>
              <div className="mt-2 max-h-72 overflow-auto">
                {failed && <p className="m-0 text-[13px] text-destructive">{t('connectorsSpace.agents.loadFailed')}</p>}
                {!failed && agents === null && <p className="m-0 text-[13px] text-muted-foreground">{t('common.loading')}</p>}
                {agents?.length === 0 && <p className="m-0 text-[13px] text-muted-foreground">{t('connectorsSpace.agents.none')}</p>}
                {agents && agents.length > 0 && (
                  <AgentLines
                    agents={agents}
                    control={(agent, labelId) => (
                      <input
                        type="checkbox"
                        className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
                        aria-labelledby={labelId}
                        checked={chosen.has(agent.name)}
                        onChange={(event) => toggle(agent.name, event.target.checked)}
                      />
                    )}
                  />
                )}
              </div>
              <p className="m-0 mt-2 text-[12.5px] text-muted-foreground">{t('connectorsSpace.agents.later')}</p>
            </fieldset>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={() => onAnswer(null)}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={(needsKey && !key.trim()) || (withAgents && agents === null && !failed)}>
              {app.auth.type === 'oauth' ? t('connectorsSpace.connect.continue', { publisher: app.publisher }) : t('apps.action.connect')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
