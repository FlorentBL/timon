'use client';

/**
 * Changing a server: its name and state, who can use it, the values it holds
 * (masked, replaceable), how it is reached, its details, and removing it. A
 * secret the daemon holds comes back masked, and a save that sends the mask back
 * keeps the stored one. Nothing is written before "Save".
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Tabs } from '@/components/ui/tabs';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { draftOfStored, isIncomplete, transportOf, type McpDraft } from '@/lib/mcp-draft';
import { useMayManageConnectors, useScopeRights } from './access';
import { ConnectorAccess } from './access-piece';
import {
  assignServer, excludeServer, fetchAgents, fetchServer, readVault, saveServer, setServerScope, type ServerDetail,
} from './api';
import {
  askedHeight, AskedFields, ServerHead, ServerPanel, ServerTabList, TransportFields, type DraftChange, type ServerTab,
} from './draft-fields';
import { Busy, Field, FIELD, McpBody, McpButton, McpDialog, McpFooter, McpHead } from './mcp-dialog';
import { assignable, holds, type AgentRef } from './model';
import type { ConnectorEntry } from './source';

type SignIn = 'none' | 'pending' | 'authorized' | 'expired';

/** Where the server's consent stands, as the daemon's own list reads it. */
function signInOf(detail: ServerDetail): SignIn {
  if (detail.transport.type !== 'http' || !detail.transport.oauth) return 'none';
  const tokens = detail.transport.oauth.tokens;
  if (!tokens) return 'pending';
  return tokens.expires_at && tokens.expires_at < Date.now() && !tokens.refresh_token ? 'expired' : 'authorized';
}

type Loaded = {
  draft: McpDraft;
  description: string;
  signIn: SignIn;
  /** Read with the declaration: the space's list may not have arrived yet, and a guess here would be saved. */
  scope: 'all' | 'some';
  /** Set for a plugin's own route: shown, never edited here. */
  plugin: { id: string; path: string } | null;
};

function loadedOf(detail: ServerDetail): Loaded {
  const { transport } = detail;
  const name = detail.name ?? '';
  const draft = transport.type === 'http' || transport.type === 'stdio'
    ? draftOfStored(name, transport)
    : draftOfStored(name, { type: 'stdio', command: '' });
  return {
    draft,
    description: detail.description ?? '',
    signIn: signInOf(detail),
    scope: detail.scope === 'all' ? 'all' : 'some',
    plugin: transport.type === 'plugin' ? { id: transport.plugin_id, path: transport.path } : null,
  };
}

/** What a save would write of the declaration, to leave it alone when nothing moved. */
const written = (draft: McpDraft, description: string): string =>
  JSON.stringify([draft.name.trim(), description.trim(), transportOf(draft)]);

type Choice = { mode: 'all' | 'some'; chosen: ReadonlySet<string>; excluded: ReadonlySet<string> };

/** The choice as the daemon holds it: the agents' own lists, and whom "all of Timon" leaves out. */
function choiceOf(scope: 'all' | 'some', agents: readonly AgentRef[], id: string): Choice {
  return {
    mode: scope,
    chosen: new Set(agents.filter((agent) => agent.mcp_servers?.includes(id) && holds(agent, id)).map((agent) => agent.name)),
    excluded: new Set(agents.filter((agent) => agent.excluded_mcp_servers?.includes(id)).map((agent) => agent.name)),
  };
}

const moved = (a: ReadonlySet<string>, b: ReadonlySet<string>): string[] => [...new Set([...a, ...b])].filter((name) => a.has(name) !== b.has(name));

export function EditDialog({ id, entry, onClose, onCloseAutoFocus, onSaved, onSignIn, onRemove }: {
  id: string;
  /** The server as the space lists it: its scope, its state, where it came from. */
  entry: ConnectorEntry | undefined;
  onClose: () => void;
  /** Where focus goes when the window closes: it has no trigger of its own (`useReturnFocus`). */
  onCloseAutoFocus?: (event: Event) => void;
  onSaved: () => void;
  onSignIn: (id: string) => void;
  onRemove: (id: string, name: string) => void;
}): ReactElement | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<McpDraft | null>(null);
  const [description, setDescription] = useState('');
  const [tab, setTab] = useState<ServerTab>('essential');
  const [saving, setSaving] = useState(false);
  const [vault, setVault] = useState(false);
  const [agents, setAgents] = useState<AgentRef[] | null>(null);
  const [agentsFailed, setAgentsFailed] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const before = useRef<Choice | null>(null);
  const rights = useScopeRights();
  const canManage = useMayManageConnectors();

  useEffect(() => {
    void fetchServer(id).then(
      (detail) => {
        const read = loadedOf(detail);
        setLoaded(read);
        setDraft(read.draft);
        setDescription(read.description);
      },
      () => { toast.error(t('mcpPage.loadFailed')); onClose(); },
    );
    void readVault().then(setVault);
  }, [id]);

  useEffect(() => {
    if (!rights.some) return;
    let alive = true;
    fetchAgents().then(
      (list) => { if (alive) setAgents(assignable(list)); },
      () => { if (alive) setAgentsFailed(true); },
    );
    return () => { alive = false; };
  }, [id, rights.some]);

  const storedScope = loaded?.scope;
  useEffect(() => {
    if (!storedScope || !agents || before.current) return;
    before.current = choiceOf(storedScope, agents, id);
    setChoice(before.current);
  }, [storedScope, agents, id]);

  if (!loaded || !draft) return null;
  const change: DraftChange = (next) => setDraft((current) => (current ? next(current) : current));
  const { plugin, signIn } = loaded;
  const name = draft.name.trim() || id;
  const editable = canManage && !plugin;
  // Claude's and Google's own declarations cannot be given to every agent.
  const offersAll = rights.all && entry?.origin !== 'google' && entry?.origin !== 'claude_cli' && entry?.origin !== 'claude_ai';
  const state = entry ? t(`connectorsSpace.state.${entry.health}`) : null;
  const signInLabel = signIn === 'authorized'
    ? t('mcpPage.oauth.reauthorize')
    : signIn === 'expired' ? t('mcpPage.oauth.reauthorizeExpired') : t('mcpPage.oauth.authorize');
  const canSignIn = editable && draft.type === 'http' && loaded.draft.type === 'http';

  const holdersNamed = (current: Choice): string[] => (agents ?? []).map((agent) => agent.name).filter((each) => current.chosen.has(each));

  const save = async (): Promise<void> => {
    if (editable && draft.type === 'stdio' && !draft.command.trim()) { toast.error(t('mcpPage.commandRequired')); return; }
    if (editable && draft.type === 'http' && !draft.url.trim()) { toast.error(t('mcpPage.urlRequired')); return; }
    setSaving(true);
    try {
      if (editable && written(draft, description) !== written(loaded.draft, loaded.description)) {
        await saveServer({ id, name: draft.name.trim() || undefined, description: description.trim() || undefined, transport: transportOf(draft) });
      }
      const was = before.current;
      if (choice && was && agents) {
        if (choice.mode !== was.mode) await setServerScope(id, choice.mode === 'all' ? 'all' : 'agents');
        const refused: string[] = [];
        if (choice.mode === 'some') {
          const names = choice.mode !== was.mode ? agents.map((agent) => agent.name) : moved(choice.chosen, was.chosen);
          if (names.length > 0) refused.push(...await assignServer(id, names, new Set(holdersNamed(choice))));
        } else {
          const touched = moved(choice.excluded, was.excluded);
          const out = touched.filter((each) => choice.excluded.has(each));
          const back = touched.filter((each) => !choice.excluded.has(each));
          if (out.length > 0) refused.push(...await excludeServer(id, out, true));
          if (back.length > 0) refused.push(...await excludeServer(id, back, false));
        }
        if (refused.length > 0) toast.error(t('connectorsSpace.agents.failed', { error: refused.join(' · ').slice(0, 200) }));
      }
      toast.success(t('mcpPage.saved', { id }));
      onSaved();
    } catch (err) {
      toast.error(t('mcpPage.saveFailed', { error: (err as Error).message.slice(0, 160) }));
    } finally {
      setSaving(false);
    }
  };

  const check = (names: string[], on: boolean): void => setChoice((current) => {
    if (!current) return current;
    // Under "all of Timon" an unticked agent is left out; else the tick is the agent's own list.
    const key = current.mode === 'all' ? 'excluded' : 'chosen';
    const next = new Set(current[key]);
    for (const each of names) if (on === (key === 'chosen')) next.add(each); else next.delete(each);
    return { ...current, [key]: next };
  });

  return (
    <McpDialog
      testId={{ 'data-server-editor': id }}
      tabbed={editable}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      // The first field is the name: focusing it would select it, one key from replacing it.
      onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}
    >
      <Tabs value={tab} onValueChange={(next) => setTab(next as ServerTab)} className="contents">
        <McpBody className={editable ? 'min-h-0 flex-1 gap-4' : undefined}>
          <McpHead title={t('connectorsSpace.editor.title', { name })} spaced />
          {editable && <ServerTabList draft={draft} />}
          {/* The first tab has no paste field here: its height goes to the list, less the state line. */}
          <ServerPanel tab="essential" alone={!editable} taken={askedHeight(draft) - 16 + (choice?.mode === 'all' ? 30 : 0)}>
            <ServerHead draft={draft} onName={(value) => change((current) => ({ ...current, name: value }))} />
            {(state || canSignIn) && (
              <div className="flex flex-wrap items-center justify-between gap-2.5" data-server-state={entry?.health}>
                <p className="m-0 min-w-0 text-[13.5px] text-muted-foreground">{entry?.item.note ?? state}</p>
                {canSignIn && (signIn !== 'none' || entry?.health === 'signin' || entry?.health === 'expired') && (
                  <McpButton variant="secondary" className="h-9 rounded-[11px] px-3.5 text-[13.5px]" onClick={() => onSignIn(id)}>{signInLabel}</McpButton>
                )}
              </div>
            )}
            {editable && <AskedFields draft={draft} onChange={change} vault={vault} />}
            {rights.some && (
              <ConnectorAccess
                agents={choice ? agents : null}
                failed={agentsFailed}
                mode={choice?.mode ?? loaded.scope}
                offersAll={offersAll}
                listsInAll
                onMode={(mode) => setChoice((current) => (current ? { ...current, mode } : current))}
                checked={(agent) => (choice?.mode === 'all' ? !choice.excluded.has(agent.name) : choice?.chosen.has(agent.name) === true)}
                onCheck={check}
                disabled={saving}
              />
            )}
            {plugin && (
              <p className="m-0 rounded-[20px] bg-muted px-4 py-3.5 text-[13.5px] text-muted-foreground">
                {t('mcpPage.editor.pluginRoute', { plugin: plugin.id, path: plugin.path })}
              </p>
            )}
          </ServerPanel>
          {editable && (
            <>
              <ServerPanel tab="connection">
                <TransportFields draft={draft} onChange={change} />
                {canSignIn && (
                  <div className="rounded-[20px] bg-muted px-4 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <span className="text-[13.5px] font-medium">
                        {t('mcpPage.oauth.title')}
                        {signIn !== 'none' && <span className="ml-2 font-normal text-muted-foreground">{t(`mcpPage.oauth.${signIn}`)}</span>}
                      </span>
                      <McpButton variant="secondary" className="h-9 rounded-[11px] px-3.5 text-[13.5px]" onClick={() => onSignIn(id)}>{signInLabel}</McpButton>
                    </div>
                    <p className="m-0 mt-1.5 text-[12.5px] text-muted-foreground">{t('connectorsSpace.editor.oauthHint', { brand: BRAND.displayName })}</p>
                  </div>
                )}
              </ServerPanel>
              <ServerPanel tab="details">
                <Field label={t('connectorsSpace.add.description')}>
                  <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t('connectorsSpace.add.descriptionHint')} className={FIELD} />
                </Field>
                <Field label={t('connectorsSpace.add.id')} hint={t('connectorsSpace.editor.idFixed')}>
                  <input value={id} disabled className={FIELD} />
                </Field>
              </ServerPanel>
            </>
          )}
          <McpFooter>
            {canManage && (
              <McpButton variant="ghost" className="mr-auto text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => onRemove(id, name)}>
                <Trash2 aria-hidden className="size-4" />
                {t('confirmDialog.delete')}
              </McpButton>
            )}
            {/* One group, so that a narrow window never leaves "Save" alone on its line. */}
            <span className="flex items-center gap-2.5">
              <McpButton variant="ghost" onClick={onClose}>{t('common.cancel')}</McpButton>
              {(editable || rights.some) && (
                <McpButton disabled={saving || (editable && isIncomplete(draft))} onClick={() => void save()}>
                  {saving && <Busy />}
                  {t('common.save')}
                </McpButton>
              )}
            </span>
          </McpFooter>
        </McpBody>
      </Tabs>
    </McpDialog>
  );
}
