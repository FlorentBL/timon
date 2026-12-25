'use client';

/**
 * Connecting a connector of the catalogue, from the question to the answer:
 * its key when it takes one and who can use it, then the wait for the
 * publisher's consent page, then what the agents get. Nothing is created before
 * the person confirms. The key stays in this window and in the body of the one
 * request that sends it.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { CircleAlert, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { AppIcon } from '@/components/app-card/app-card';
import type { AppCardApp } from '@/components/app-card/app-card-context';
import { agentLabel } from '@/lib/agent-display-name-rule';
import { t } from '@/lib/i18n';
import { PluginCover } from '../cover';
import { useAccessChoice } from './access-state';
import { ConnectorAccess } from './access-piece';
import { checkServer, connectApp, fetchServer, startSignIn } from './api';
import {
  Busy, ConsentWait, DoneScreen, Field, FIELD, McpBody, McpButton, McpDialog, McpFooter, McpHead, useConsentAnswer, whoSentence,
} from './mcp-dialog';
import { connectorCover } from './parts';
import type { ConnectorEntry } from './source';

export type ConnectRequest = {
  slug: string;
  app: AppCardApp;
  /** The first connection: who can use it is asked then. */
  first: boolean;
  /** The key the card already took, when it did. */
  key?: string;
};

/** How the connection goes, said under the title. */
function how(app: AppCardApp): string {
  if (app.auth.type === 'oauth') return t('connectorsSpace.connect.oauth', { publisher: app.publisher });
  return app.auth.type === 'key' ? t('apps.details.keyKept') : t('apps.details.noAccount');
}

/** The tools the saved server answers with; none when it cannot be asked. */
async function toolsOf(id: string): Promise<string[]> {
  try {
    const { transport } = await fetchServer(id);
    if (transport.type !== 'http') return [];
    const result = await checkServer({ id, transport: { type: 'http', url: transport.url, headers: transport.headers ?? {} } });
    return result.ok ? result.tools.map((tool) => tool.title || tool.name) : [];
  } catch {
    return [];
  }
}

type Phase =
  | { at: 'ask' }
  | { at: 'working' }
  | { at: 'waiting'; url: string }
  | { at: 'done'; tools: string[] }
  | { at: 'failed'; reason: string; signIn: boolean };

export function ConnectDialog({ request, entry, onConnected, onConsent, onClose, onCloseAutoFocus }: {
  request: ConnectRequest;
  /** The connector as the space lists it, for its banner. */
  entry: ConnectorEntry | undefined;
  /** The connection was made: the server exists. */
  onConnected: () => void;
  /** Opens the publisher's consent page and keeps its link. */
  onConsent: (id: string, url: string) => void;
  onClose: () => void;
  /** Where focus goes when the window closes: it has no trigger of its own (`useReturnFocus`). */
  onCloseAutoFocus?: (event: Event) => void;
}): ReactElement {
  const { app, first, slug } = request;
  const id = app.mcpId;
  const needsKey = app.auth.type === 'key' && !request.key;
  const interactive = needsKey || first;
  const [phase, setPhase] = useState<Phase>({ at: interactive ? 'ask' : 'working' });
  const [key, setKey] = useState('');
  const access = useAccessChoice(first);
  const made = useRef(false);

  const signIn = async (): Promise<void> => {
    try {
      const url = await startSignIn(id, '/apps');
      onConsent(id, url);
      setPhase({ at: 'waiting', url });
    } catch (err) {
      setPhase({ at: 'failed', reason: t('mcpPage.oauthStartFailed', { error: (err as Error).message.slice(0, 160) }), signIn: true });
    }
  };

  const connect = async (): Promise<void> => {
    setPhase({ at: 'working' });
    let next: 'oauth' | null;
    try {
      ({ next } = await connectApp(slug, request.key ?? (needsKey ? key.trim() : undefined)));
    } catch (err) {
      setPhase({ at: 'failed', reason: t('apps.toast.connectFailed', { name: app.name, error: (err as Error).message.slice(0, 160) }), signIn: false });
      return;
    }
    made.current = true;
    if (first) {
      try {
        const refused = await access.apply(id);
        if (refused.length > 0) toast.error(t('connectorsSpace.agents.failed', { error: refused.join(' · ').slice(0, 200) }));
      } catch (err) {
        toast.error(t('connectorsSpace.agents.failed', { error: (err as Error).message.slice(0, 200) }));
      }
    }
    onConnected();
    if (next === 'oauth') await signIn();
    else setPhase({ at: 'done', tools: await toolsOf(id) });
  };

  // Nothing to ask: connecting again, or with the key the card took.
  const started = useRef(false);
  useEffect(() => {
    if (interactive || started.current) return;
    started.current = true;
    void connect();
  }, []);

  useConsentAnswer(phase.at === 'waiting' ? id : null, (ok, error) => {
    if (!ok) {
      setPhase({ at: 'failed', reason: t('mcpPage.oauthFailed', { error: error || t('apiErrors.unknown') }), signIn: true });
      return;
    }
    void toolsOf(id).then((tools) => setPhase({ at: 'done', tools }));
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if ((needsKey && !key.trim()) || (first && !access.ready)) return;
    void connect();
  };

  const who = first && access.rights.some
    ? whoSentence(
      access.mode === 'all' ? 'all' : 'agents',
      (access.agents ?? []).filter((agent) => access.chosen.has(agent.name)).map(agentLabel),
    )
    : null;
  const busy = phase.at === 'working';
  const asking = phase.at === 'ask' || (busy && interactive);

  return (
    <McpDialog
      testId={{ 'data-connect-dialog': id }}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      // The key when the service asks for one, else the window: never a ring around "Cancel" on opening.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        const content = event.currentTarget as HTMLElement;
        (content.querySelector<HTMLElement>('input[type="password"]') ?? content).focus();
      }}
      banner={phase.at !== 'done' && entry ? <PluginCover source={connectorCover(entry)} /> : undefined}
    >
      {phase.at === 'done' ? (
        <DoneScreen name={app.name} who={who} tools={phase.tools} onDone={onClose} />
      ) : (
        <McpBody>
          {entry && (
            <span aria-hidden className="relative -mt-[66px] block size-[76px] shrink-0 self-start rounded-[23px] ring-[6px] ring-popover [&>span]:!size-[76px] [&>span]:!rounded-[23px] [&>span]:!text-[24px] [&>span_svg]:!size-[42px]">
              <AppIcon icon={app.icon} size="lg" />
            </span>
          )}
          {phase.at === 'waiting' ? (
            <ConsentWait publisher={app.publisher} onReopen={() => onConsent(id, phase.url)} />
          ) : phase.at === 'failed' ? (
            <>
              <McpHead title={t('connectorsSpace.add.failedTitle', { name: app.name })} spaced={!entry} />
              <p role="alert" className="m-0 flex gap-2.5 break-words rounded-[20px] bg-warning/10 px-4 py-3.5 text-[14px] text-warning">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                {phase.reason}
              </p>
              <McpFooter>
                <McpButton variant="ghost" onClick={onClose}>{t('common.cancel')}</McpButton>
                <McpButton
                  autoFocus
                  onClick={() => {
                    if (phase.signIn) void signIn();
                    else if (interactive) setPhase({ at: 'ask' });
                    else void connect();
                  }}
                >
                  {t('connectorsSpace.connect.retry')}
                </McpButton>
              </McpFooter>
            </>
          ) : (
            <form onSubmit={submit} className="flex min-w-0 flex-col gap-[22px]">
              <McpHead
                title={t('connectorsSpace.connect.title', { name: app.name })}
                text={<><span className="block">{app.tagline}</span>{how(app)}</>}
                spaced={!entry}
              />
              {asking && needsKey && app.auth.type === 'key' && (
                <div className="flex flex-col gap-1.5">
                  <Field label={app.auth.label}>
                    <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(event) => setKey(event.target.value)} className={FIELD} />
                  </Field>
                  <a href={app.auth.helpUrl} target="_blank" rel="noopener noreferrer" className="self-start text-[13px] underline underline-offset-2">
                    {t('apps.details.getKey')}
                  </a>
                </div>
              )}
              {asking && first && access.rights.some && (
                <ConnectorAccess
                  agents={access.agents}
                  failed={access.failed}
                  mode={access.mode}
                  offersAll={access.rights.all}
                  onMode={access.setMode}
                  checked={(agent) => access.chosen.has(agent.name)}
                  onCheck={access.choose}
                  disabled={busy}
                />
              )}
              <McpFooter>
                <McpButton variant="ghost" onClick={onClose}>{t('common.cancel')}</McpButton>
                <McpButton type="submit" disabled={busy || (needsKey && !key.trim()) || (first && !access.ready)}>
                  {busy && <Busy />}
                  {app.auth.type === 'oauth' ? t('connectorsSpace.connect.continue', { publisher: app.publisher }) : t('apps.action.connect')}
                  {app.auth.type === 'oauth' && !busy && <ExternalLink aria-hidden className="size-4" />}
                </McpButton>
              </McpFooter>
            </form>
          )}
        </McpBody>
      )}
    </McpDialog>
  );
}
