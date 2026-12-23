'use client';

/**
 * The form that adds or changes an MCP server: a command run on this machine
 * or an address. A secret value the daemon holds comes back masked, and a save
 * that sends the mask back keeps the stored one.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Cloud, KeyRound, Server, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { fetchServer, saveServer, type ServerDetail } from './api';

type Transport = 'stdio' | 'http' | 'plugin';

type Draft = {
  id: string;
  name: string;
  description: string;
  transport: Transport;
  // stdio
  command: string;
  argsText: string;
  envText: string;
  // http
  url: string;
  headersText: string;
  /** Set for a plugin's own route: shown, never edited here. */
  pluginRoute: { pluginId: string; path: string } | null;
};

const BLANK: Draft = {
  id: '',
  name: '',
  description: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  envText: '',
  url: '',
  headersText: '',
  pluginRoute: null,
};

type SignIn = 'none' | 'pending' | 'authorized' | 'expired';

function parseLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

export function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key) out[key] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function kvToLines(map?: Record<string, string>): string {
  return Object.entries(map || {}).map(([key, value]) => `${key}=${value}`).join('\n');
}

function draftOf(detail: ServerDetail): Draft {
  const base = { ...BLANK, id: detail.id, name: detail.name || '', description: detail.description || '' };
  const { transport } = detail;
  if (transport.type === 'plugin') {
    return { ...base, transport: 'plugin', pluginRoute: { pluginId: transport.plugin_id, path: transport.path } };
  }
  if (transport.type === 'stdio') {
    return { ...base, transport: 'stdio', command: transport.command, argsText: (transport.args || []).join('\n'), envText: kvToLines(transport.env) };
  }
  if (transport.type === 'http') return { ...base, transport: 'http', url: transport.url, headersText: kvToLines(transport.headers) };
  return base;
}

/** Where the server's consent stands, as the daemon's own list reads it. */
function signInOf(detail: ServerDetail): SignIn {
  if (detail.transport.type !== 'http' || !detail.transport.oauth) return 'none';
  const tokens = detail.transport.oauth.tokens;
  if (!tokens) return 'pending';
  return tokens.expires_at && tokens.expires_at < Date.now() && !tokens.refresh_token ? 'expired' : 'authorized';
}

const LABEL = 'text-[12px] font-semibold text-muted-foreground';

export function ServerEditor({ id, onClose, onCloseAutoFocus, onSaved, onSignIn, onRemove }: {
  /** `null`: a new server. */
  id: string | null;
  onClose: () => void;
  /** Where focus goes when the form closes: it has no trigger of its own (`useReturnFocus`). */
  onCloseAutoFocus?: (event: Event) => void;
  onSaved: (id: string) => void;
  onSignIn: (id: string) => void;
  onRemove: (id: string, name: string) => void;
}): ReactElement | null {
  const [draft, setDraft] = useState<Draft | null>(id === null ? BLANK : null);
  const [signIn, setSignIn] = useState<SignIn>('none');
  const [saving, setSaving] = useState(false);
  const idInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (id === null) return;
    void fetchServer(id).then(
      (detail) => { setDraft(draftOf(detail)); setSignIn(signInOf(detail)); },
      () => { toast.error(t('mcpPage.loadFailed')); onClose(); },
    );
  }, [id]);

  if (!draft) return null;
  const patch = (next: Partial<Draft>): void => setDraft((current) => (current ? { ...current, ...next } : current));

  async function save(current: Draft): Promise<void> {
    const serverId = current.id.trim();
    if (!/^[a-z0-9._-]+$/.test(serverId)) {
      toast.error(t('mcpPage.invalidId'));
      return;
    }
    const transport = current.transport === 'stdio'
      ? { type: 'stdio' as const, command: current.command.trim(), args: parseLines(current.argsText), env: parseKv(current.envText) }
      : { type: 'http' as const, url: current.url.trim(), headers: parseKv(current.headersText) };
    if (transport.type === 'stdio' && !transport.command) {
      toast.error(t('mcpPage.commandRequired'));
      return;
    }
    if (transport.type === 'http' && !transport.url) {
      toast.error(t('mcpPage.urlRequired'));
      return;
    }
    setSaving(true);
    try {
      await saveServer({
        id: serverId,
        name: current.name.trim() || undefined,
        description: current.description.trim() || undefined,
        transport,
      });
      toast.success(t('mcpPage.saved', { id: serverId }));
      onSaved(serverId);
    } catch (err) {
      toast.error(t('mcpPage.saveFailed', { error: (err as Error).message.slice(0, 160) }));
    } finally {
      setSaving(false);
    }
  }

  const signInLabel = signIn === 'authorized'
    ? t('mcpPage.oauth.reauthorize')
    : signIn === 'expired' ? t('mcpPage.oauth.reauthorizeExpired') : t('mcpPage.oauth.authorize');

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="max-h-[88vh] max-w-[760px] gap-0 overflow-hidden p-0 flex flex-col"
        data-server-editor={id ?? 'new'}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={(event) => { if (id === null) { event.preventDefault(); idInput.current?.focus(); } }}
      >
        <DialogHeader className="flex-col gap-1.5 space-y-0 px-5 py-4 pr-12 text-left">
          <div className="flex flex-wrap items-center gap-3">
            <Input
              ref={idInput}
              value={draft.id}
              disabled={id !== null}
              onChange={(event) => patch({ id: event.target.value })}
              placeholder="my-mcp-id" // i18n-exempt: sample identifier
              aria-label={t('pluginsArea.items.identifier')}
              className="h-8 w-56 max-w-full font-semibold"
            />
            <Badge variant={id ? 'default' : 'secondary'}>{id ? t('mcpPage.editor.editing') : t('mcpPage.editor.new')}</Badge>
          </div>
          <p className="m-0 text-[11.5px] text-muted-foreground">
            {t('mcpPage.editor.idHintFile')}
            <code /* code-font: file path */ className="mx-1 break-all font-mono">~/.timon/mcp/&lt;id&gt;.json</code>
            {t('mcpPage.editor.idHintReference')} <code /* code-font: config key */ className="font-mono">mcp_servers</code>{' '}
            {t('mcpPage.editor.idHintAllowed')} <code /* code-font: character set */ className="font-mono">a-z 0-9 . _ -</code>
          </p>
          <DialogTitle className="sr-only">{id ? t('mcpPage.editor.editTitle', { id }) : t('mcpPage.editor.newTitle')}</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-col gap-4 overflow-auto px-5 py-3">
          <div className="grid gap-1.5">
            <label className={LABEL}>{t('mcpPage.editor.displayName')}</label>
            <Input value={draft.name} onChange={(event) => patch({ name: event.target.value })} placeholder={t('mcpPage.editor.displayNamePlaceholder')} />
            <p className="m-0 text-[11px] text-muted-foreground">
              {t('mcpPage.editor.displayNameHintKey')}
              <code /* code-font: file name */ className="mx-1 font-mono">.mcp.json</code>
              {t('mcpPage.editor.displayNameHintTools')} <code /* code-font: tool name pattern */ className="break-all font-mono">mcp__&lt;name&gt;__&lt;tool&gt;</code>.{' '}
              {t('mcpPage.editor.displayNameHintFallback')}
            </p>
          </div>
          <div className="grid gap-1.5">
            <label className={LABEL}>{t('mcpPage.editor.description')}</label>
            <Textarea
              value={draft.description}
              onChange={(event) => patch({ description: event.target.value })}
              className="min-h-[60px]"
              placeholder={t('mcpPage.editor.descriptionPlaceholder')}
            />
          </div>

          {draft.pluginRoute ? (
            <p className="m-0 rounded-lg bg-muted px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
              {t('mcpPage.editor.pluginRoute', { plugin: draft.pluginRoute.pluginId, path: draft.pluginRoute.path })}
            </p>
          ) : (
            <Tabs value={draft.transport} onValueChange={(value) => patch({ transport: value as Transport })}>
              <TabsList className="grid w-fit grid-cols-2">
                <TabsTrigger value="stdio" className="gap-1.5"><Server className="size-3.5" /> {t('mcpPage.editor.stdioTab')}</TabsTrigger>
                <TabsTrigger value="http" className="gap-1.5"><Cloud className="size-3.5" /> {t('mcpPage.editor.httpTab')}</TabsTrigger>
              </TabsList>
              <TabsContent value="stdio" className="mt-3 space-y-3">
                <div className="grid gap-1.5">
                  <label className={LABEL}>{t('mcpPage.editor.command')}</label>
                  <Input
                    /* code-font: shell command */ className="font-mono"
                    value={draft.command}
                    onChange={(event) => patch({ command: event.target.value })}
                    placeholder="npx" // i18n-exempt: sample command
                  />
                </div>
                <div className="grid gap-1.5">
                  <label className={LABEL}>
                    {t('mcpPage.editor.arguments')} <span className="font-normal">{t('mcpPage.editor.argumentsHint')}</span>
                  </label>
                  <Textarea
                    /* code-font: command arguments */ className="min-h-[90px] font-mono text-[12px]"
                    value={draft.argsText}
                    onChange={(event) => patch({ argsText: event.target.value })}
                    // i18n-exempt: sample arguments
                    placeholder={`-y\n@modelcontextprotocol/server-filesystem\n/workspace`}
                  />
                </div>
                <div className="grid gap-1.5">
                  <label className={LABEL}>
                    {t('mcpPage.editor.environment')} <span className="font-normal">{t('mcpPage.editor.environmentHint')}</span>
                  </label>
                  <Textarea
                    /* code-font: environment variables */ className="min-h-[70px] font-mono text-[12px]"
                    value={draft.envText}
                    onChange={(event) => patch({ envText: event.target.value })}
                    // i18n-exempt: sample environment
                    placeholder={`NODE_ENV=production\nAPI_KEY=...`}
                  />
                </div>
              </TabsContent>
              <TabsContent value="http" className="mt-3 space-y-3">
                <div className="grid gap-1.5">
                  <label className={LABEL}>{t('mcpPage.editor.url')}</label>
                  <Input
                    /* code-font: URL */ className="font-mono"
                    value={draft.url}
                    onChange={(event) => patch({ url: event.target.value })}
                    placeholder="https://api.example.com/mcp" // i18n-exempt: sample URL
                  />
                </div>
                {id ? (
                  <div className="rounded-lg bg-muted px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <KeyRound className="size-3.5 text-muted-foreground" />
                      <span className="text-[12px] font-semibold">{t('mcpPage.oauth.title')}</span>
                      {signIn !== 'none' && <Badge variant="outline" className="font-normal">{t(`mcpPage.oauth.${signIn}`)}</Badge>}
                      <Button type="button" size="sm" variant="secondary" onClick={() => onSignIn(id)} className="ml-auto h-7">{signInLabel}</Button>
                    </div>
                    <p className="m-0 mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                      {t('mcpPage.oauth.hintBefore', { brand: BRAND.displayName })}{' '}
                      <code /* code-font: HTTP header name */ className="font-mono">Authorization</code>{' '}
                      {t('mcpPage.oauth.hintAfter')}
                    </p>
                  </div>
                ) : (
                  <p className="m-0 rounded-lg bg-muted px-3 py-2 text-[11.5px] text-muted-foreground">{t('mcpPage.editor.saveBeforeOAuth')}</p>
                )}
                <div className="grid gap-1.5">
                  <label className={LABEL}>
                    {t('mcpPage.editor.headers')} <span className="font-normal">{t('mcpPage.editor.headersHint')}</span>
                  </label>
                  <Textarea
                    /* code-font: HTTP headers */ className="min-h-[90px] font-mono text-[12px]"
                    value={draft.headersText}
                    onChange={(event) => patch({ headersText: event.target.value })}
                    // i18n-exempt: sample headers
                    placeholder={`Authorization=Bearer xxx\nX-Custom-Header=value`}
                  />
                </div>
              </TabsContent>
            </Tabs>
          )}
        </div>

        <DialogFooter className="gap-2 px-5 py-4">
          {id && (
            <Button type="button" variant="ghost" onClick={() => onRemove(id, draft.name || id)} className="mr-auto gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive">
              <Trash2 className="size-3.5" /> {t('confirmDialog.delete')}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          {!draft.pluginRoute && (
            <Button type="button" onClick={() => void save(draft)} disabled={saving}>
              {saving ? t('mcpPage.editor.saving') : t('common.save')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
