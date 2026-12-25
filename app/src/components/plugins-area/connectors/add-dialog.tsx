'use client';

/**
 * Adding an MCP server: paste what the service's documentation gives, say who
 * can use it, and Timon tries it before saving it. The text is read here, by
 * `lib/mcp-paste.ts`: pasting runs and sends nothing. An install script is
 * downloaded, never run, once the person asks for it (`install-script.tsx`).
 */
import { useEffect, useRef, useState, type ClipboardEvent, type ReactElement } from 'react';
import { CircleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Tabs } from '@/components/ui/tabs';
import { agentLabel } from '@/lib/agent-display-name-rule';
import { hasKey, t } from '@/lib/i18n';
import {
  emptyDraft, freeId, ID_PATTERN, isIncomplete, transportOf, type McpDraft, type McpTransportBody,
} from '@/lib/mcp-draft';
import { readInstallScript, readMcpPaste, redactPaste, restorePaste } from '@/lib/mcp-paste';
import { cn } from '@/lib/utils';
import { useAccessChoice } from './access-state';
import { ConnectorAccess } from './access-piece';
import { checkServer, listServerIds, readVault, saveServer, startSignIn, type CheckResult } from './api';
import {
  askedHeight, AskedFields, ServerHead, ServerPanel, ServerTabList, TransportFields, type DraftChange, type ServerTab,
} from './draft-fields';
import { InstallScriptNotice } from './install-script';
import {
  Busy, ConsentWait, DoneScreen, Field, FIELD, McpBody, McpButton, McpDialog, McpFooter, McpHead, useConsentAnswer, whoSentence,
} from './mcp-dialog';

/** Server names Timon registers itself in every session: a declaration under one would be dropped. */
const RESERVED_IDS = ['timon', 'timon_ask', 'timon_permission', 'timon-browser', 'timon-computer', 'chrome', 'grepai'];

const EXAMPLES = [
  ['address', 'https://mcp.example.com/mcp'], // i18n-exempt: sample address
  ['command', 'npx -y @modelcontextprotocol/server-filesystem ~/Documents'], // i18n-exempt: sample command
  ['config', '{\n  "mcpServers": {\n    "weather": {\n      "command": "npx",\n      "args": ["-y", "weather-mcp"],\n      "env": { "WEATHER_API_KEY": "<your key>" }\n    }\n  }\n}'], // i18n-exempt: sample block
] as const;

/** `npx` downloads on its first run, alone or behind `cmd /c`: the one wait worth announcing. */
function runsNpx(draft: McpDraft): boolean {
  return draft.type === 'stdio' && [draft.command, ...draft.args].some((part) => /(^|[\\/])npx(\.cmd)?$/.test(part));
}

type Step =
  | { at: 'form' }
  | { at: 'checking' }
  | { at: 'failed'; reason: string; local: boolean; canAdd: boolean }
  | { at: 'waiting'; id: string; url: string }
  | { at: 'done'; id: string; tools: string[]; note?: string };

/** Why the check failed, in the reader's words; the daemon's sentence for a code unknown here. */
export function checkReason(error: { code: string; message: string }): string {
  const key = `connectorsSpace.check.${error.code}`;
  return hasKey(key) ? t(key) : error.message;
}

const toolNames = (result: CheckResult): string[] => (result.ok ? result.tools.map((tool) => tool.title || tool.name) : []);

export function AddDialog({ reserved, onClose, onCloseAutoFocus, onConsent }: {
  /** Identifiers a new server must not take, beyond those the daemon holds: the catalogue's. */
  reserved: readonly string[];
  /** `id`: the server that was saved, `null` when none was. */
  onClose: (id: string | null) => void;
  onCloseAutoFocus?: (event: Event) => void;
  /** Opens a publisher's consent page and keeps its link. */
  onConsent: (id: string, url: string) => void;
}): ReactElement {
  const [paste, setPaste] = useState<{ shown: string; kept: string[] }>({ shown: '', kept: [] });
  const [found, setFound] = useState<McpDraft[]>([]);
  const [draft, setDraft] = useState<McpDraft | null>(null);
  const [description, setDescription] = useState('');
  const [typedId, setTypedId] = useState<string | null>(null);
  const [tab, setTab] = useState<ServerTab>('essential');
  const [step, setStep] = useState<Step>({ at: 'form' });
  const [vault, setVault] = useState(false);
  const [taken, setTaken] = useState<string[]>([]);
  const access = useAccessChoice(true);
  const field = useRef<HTMLTextAreaElement>(null);
  const saved = useRef<string | null>(null);
  const running = useRef<AbortController | null>(null);

  useEffect(() => {
    void readVault().then(setVault);
    void listServerIds().then(setTaken, () => undefined);
    // Closing while the server is being tried drops the try.
    return () => running.current?.abort();
  }, []);

  const read = (next: { shown: string; kept: string[] }): void => {
    setPaste(next);
    show(readMcpPaste(restorePaste(next.shown, next.kept)));
  };

  const show = (drafts: McpDraft[]): void => {
    setFound(drafts);
    setDraft(drafts[0] ?? null);
    setTypedId(null);
    setDescription('');
    setTab('essential');
  };

  /** Nothing to recognise: what there is to fill is how the server is reached. */
  const byHand = (): void => {
    setDraft(emptyDraft('http'));
    setTab('connection');
  };

  /** Height the optional parts of the first tab take from the list of agents, in pixels. */
  const takenHeight = (current: McpDraft): number =>
    askedHeight(current) + (found.length > 1 ? 75 : 0) + (paste.shown.includes('\n') ? 40 : 0);

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    event.preventDefault();
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    // Masked before it is ever painted.
    read(redactPaste(value.slice(0, selectionStart) + text + value.slice(selectionEnd), paste.kept));
  };

  const change: DraftChange = (next) => setDraft((current) => (current ? next(current) : current));
  const reservedIds = [...RESERVED_IDS, ...reserved, ...taken];
  const computedId = draft ? freeId(draft.name, new Set(reservedIds)) : '';
  const id = typedId ?? computedId;
  const who = (): string | null => whoSentence(
    access.mode === 'all' && access.rights.all ? 'all' : 'agents',
    access.rights.some ? (access.agents ?? []).filter((agent) => access.chosen.has(agent.name)).map(agentLabel) : null,
  );
  const close = (): void => onClose(saved.current);

  /** Saves the declaration under an identifier nothing holds, then gives it to whom was chosen. */
  const declare = async (current: McpDraft, transport: McpTransportBody): Promise<string> => {
    const held = new Set([...RESERVED_IDS, ...reserved, ...await listServerIds()]);
    const serverId = typedId === null ? freeId(current.name, held) : typedId.trim();
    if (!ID_PATTERN.test(serverId)) throw new Error(t('connectorsSpace.add.badId'));
    if (held.has(serverId)) throw new Error(t('connectorsSpace.add.takenId'));
    await saveServer({
      id: serverId,
      name: current.name.trim() || undefined,
      description: description.trim() || undefined,
      transport,
    });
    saved.current = serverId;
    try {
      const refused = await access.apply(serverId);
      if (refused.length > 0) toast.error(t('connectorsSpace.agents.failed', { error: refused.join(' · ').slice(0, 200) }));
    } catch (err) {
      toast.error(t('connectorsSpace.agents.failed', { error: (err as Error).message.slice(0, 200) }));
    }
    return serverId;
  };

  const submit = async (untried: boolean): Promise<void> => {
    if (!draft) return;
    const current = draft;
    const transport = transportOf(current);
    const local = transport.type === 'stdio';
    let tools: string[] = [];
    let consent = false;
    if (!untried) {
      setStep({ at: 'checking' });
      const controller = new AbortController();
      running.current = controller;
      try {
        const result = await checkServer({ transport }, controller.signal);
        if (controller.signal.aborted) return;
        consent = !result.ok && result.error.code === 'oauth_required';
        if (!result.ok && !consent) {
          setStep({ at: 'failed', reason: checkReason(result.error), local, canAdd: true });
          return;
        }
        tools = toolNames(result);
      } catch (err) {
        if (!controller.signal.aborted) setStep({ at: 'failed', reason: (err as Error).message, local, canAdd: true });
        return;
      }
    } else {
      setStep({ at: 'checking' });
    }
    let serverId: string;
    try {
      serverId = await declare(current, transport);
    } catch (err) {
      setStep({ at: 'failed', reason: (err as Error).message, local: false, canAdd: false });
      return;
    }
    if (!consent) {
      setStep({ at: 'done', id: serverId, tools, note: untried ? t('connectorsSpace.add.untried') : undefined });
      return;
    }
    try {
      const url = await startSignIn(serverId, '/apps');
      onConsent(serverId, url);
      setStep({ at: 'waiting', id: serverId, url });
    } catch (err) {
      setStep({ at: 'done', id: serverId, tools, note: t('mcpPage.oauthStartFailed', { error: (err as Error).message.slice(0, 160) }) });
    }
  };

  const waiting = step.at === 'waiting' ? step : null;
  useConsentAnswer(waiting?.id ?? null, (ok, error) => {
    if (!waiting || !draft) return;
    if (!ok) {
      setStep({ at: 'done', id: waiting.id, tools: [], note: t('mcpPage.oauthFailed', { error: error || t('apiErrors.unknown') }) });
      return;
    }
    void checkServer({ id: waiting.id, transport: transportOf(draft) })
      .then(toolNames, () => [])
      .then((tools) => setStep({ at: 'done', id: waiting.id, tools }));
  });

  const install = draft ? null : readInstallScript(restorePaste(paste.shown, paste.kept));
  const unread = paste.shown.trim() !== '' && !draft && !install;
  const checking = step.at === 'checking';

  return (
    <McpDialog
      testId={{ 'data-add-server': step.at }}
      tabbed={draft !== null && (step.at === 'form' || step.at === 'checking')}
      onClose={close}
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenAutoFocus={(event) => { event.preventDefault(); field.current?.focus(); }}
    >
      {step.at === 'done' && draft ? (
        <DoneScreen name={draft.name.trim() || step.id} who={who()} tools={step.tools} note={step.note} onDone={close} />
      ) : step.at === 'waiting' && draft ? (
        <McpBody>
          <ConsentWait publisher={draft.name.trim() || step.id} onReopen={() => onConsent(step.id, step.url)} />
        </McpBody>
      ) : step.at === 'failed' && draft ? (
        <McpBody>
          <McpHead title={t('connectorsSpace.add.failedTitle', { name: draft.name.trim() || id })} spaced />
          <div role="alert" className="flex gap-2.5 rounded-[20px] bg-warning/10 px-4 py-3.5 text-[14px] text-warning">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 break-words">
              <p className="m-0">{step.reason}</p>
              {step.local && <p className="m-0 mt-2 text-muted-foreground">{t('connectorsSpace.add.stricter')}</p>}
            </div>
          </div>
          <McpFooter>
            {step.canAdd && <McpButton variant="ghost" onClick={() => void submit(true)}>{t('connectorsSpace.add.anyway')}</McpButton>}
            <McpButton autoFocus onClick={() => setStep({ at: 'form' })}>{t('connectorsSpace.add.fix')}</McpButton>
          </McpFooter>
        </McpBody>
      ) : (
        <Tabs value={tab} onValueChange={(next) => setTab(next as ServerTab)} className="contents">
          <McpBody className={draft ? 'min-h-0 flex-1 gap-4' : undefined}>
            <McpHead title={t('connectorsSpace.add.title')} text={draft ? undefined : t('connectorsSpace.add.intro')} spaced />
            {draft && <ServerTabList draft={draft} />}
            {/* Always the same element, so that the paste field keeps its focus when the tabs appear. */}
            <ServerPanel tab="essential" alone={!draft} taken={draft ? takenHeight(draft) : 0}>
              <div className="min-w-0">
                <textarea
                  ref={field}
                  value={paste.shown}
                  onChange={(event) => read({ shown: event.target.value, kept: paste.kept })}
                  onPaste={onPaste}
                  onBlur={() => setPaste((current) => redactPaste(current.shown, current.kept))}
                  spellCheck={false}
                  autoComplete="off"
                  aria-label={t('connectorsSpace.add.pasteLabel')}
                  placeholder={t('connectorsSpace.add.pasteHere')}
                  className={cn(
                    'block w-full min-w-0 resize-none break-words rounded-[18px] border-[1.5px] border-border bg-muted px-[17px] py-[15px] outline-none [field-sizing:content] focus:border-primary focus:bg-popover [@media_(pointer:coarse)]:text-[16px]',
                    draft ? 'max-h-[92px] min-h-[52px] text-[13px] text-muted-foreground focus:max-h-[190px]' : 'max-h-[190px] min-h-[92px] text-[14.5px]',
                  )}
                />
                {install && <InstallScriptNotice key={install.url} install={install} onFound={show} onByHand={byHand} />}
                {unread && (
                  <div className="mt-2.5 text-[13.5px]">
                    <p role="status" className="m-0 flex gap-2 text-warning">
                      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                      {t('connectorsSpace.add.unread')}
                    </p>
                    <button
                      type="button"
                      className="mt-2 rounded-lg font-medium text-primary"
                      onClick={byHand}
                    >
                      {t('connectorsSpace.add.byHand')}
                    </button>
                  </div>
                )}
                {!paste.shown && !draft && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="text-muted-foreground">{t('connectorsSpace.add.tryWith')}</span>
                    {EXAMPLES.map(([kind, sample]) => (
                      <button key={kind} type="button" className="h-[31px] rounded-full bg-muted px-3 hover:bg-foreground/[0.08]" onClick={() => read({ shown: sample, kept: [] })}>
                        {t(`connectorsSpace.add.example.${kind}`)}
                      </button>
                    ))}
                    <button type="button" className="rounded-lg px-1 font-medium text-primary" onClick={byHand}>
                      {t('connectorsSpace.add.byHand')}
                    </button>
                  </div>
                )}
              </div>
              {found.length > 1 && (
                <div role="group" aria-label={t('connectorsSpace.add.several', { count: found.length })} className="min-w-0">
                  <p className="m-0 mb-2 text-[13.5px]">{t('connectorsSpace.add.several', { count: found.length })}</p>
                  <div className="flex flex-wrap gap-2">
                    {found.map((each, index) => (
                      <button
                        key={index}
                        type="button"
                        aria-pressed={draft?.url === each.url && draft.command === each.command && draft.args.join(' ') === each.args.join(' ')}
                        onClick={() => { setDraft(each); setTypedId(null); }}
                        className="h-[31px] rounded-full bg-muted px-3 text-[13px] aria-pressed:bg-primary/15 aria-pressed:font-semibold aria-pressed:text-primary"
                      >
                        {each.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {draft && (
                <>
                  <ServerHead draft={draft} onName={(name) => change((current) => ({ ...current, name }))} />
                  <AskedFields draft={draft} onChange={change} vault={vault} />
                  {access.rights.some && (
                    <ConnectorAccess
                      agents={access.agents}
                      failed={access.failed}
                      mode={access.mode}
                      offersAll={access.rights.all}
                      onMode={access.setMode}
                      checked={(agent) => access.chosen.has(agent.name)}
                      onCheck={access.choose}
                    />
                  )}
                </>
              )}
            </ServerPanel>
            {draft && (
              <>
                <ServerPanel tab="connection">
                  <TransportFields draft={draft} onChange={change} />
                </ServerPanel>
                <ServerPanel tab="details">
                  <Field label={t('connectorsSpace.add.description')}>
                    <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t('connectorsSpace.add.descriptionHint')} className={FIELD} />
                  </Field>
                  <Field label={t('connectorsSpace.add.id')} hint={t('connectorsSpace.add.idHint')}>
                    <input value={id} spellCheck={false} autoComplete="off" onChange={(event) => setTypedId(event.target.value)} className={FIELD} />
                  </Field>
                </ServerPanel>
              </>
            )}
            <McpFooter>
              {checking && draft && runsNpx(draft) && <p role="status" className="m-0 min-w-[200px] flex-1 text-[13px] text-muted-foreground">{t('connectorsSpace.add.checkingNote')}</p>}
              <McpButton variant="ghost" onClick={close}>{t('common.cancel')}</McpButton>
              <McpButton
                disabled={!draft || checking || isIncomplete(draft) || !access.ready}
                onClick={() => void submit(false)}
              >
                {checking && <Busy />}
                {checking ? t('connectorsSpace.add.checking') : t('connectorsSpace.add.submit')}
              </McpButton>
            </McpFooter>
          </McpBody>
        </Tabs>
      )}
    </McpDialog>
  );
}
