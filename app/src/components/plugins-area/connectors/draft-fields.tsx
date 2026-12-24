'use client';

/**
 * The fields of a server's draft, shared by the window that adds one and the
 * window that changes one: the tabs, the values asked for up front, and how the
 * server is reached.
 */
import { useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { Cloud, Monitor, Plus, X } from 'lucide-react';
import { TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { t } from '@/lib/i18n';
import {
  emptyPair, joinCommandLine, liveBlanks, splitCommandLine, type McpDraft, type McpPair,
} from '@/lib/mcp-draft';
import { humanLabel, namesSecret } from '@/lib/mcp-paste';
import { cn } from '@/lib/utils';
import { Field, FIELD } from './mcp-dialog';

export type DraftChange = (change: (draft: McpDraft) => McpDraft) => void;

/** The server a draft describes, its name editable in place. */
export function ServerHead({ draft, onName, children }: {
  draft: McpDraft;
  onName: (name: string) => void;
  /** Under the name, instead of where the server runs. */
  children?: ReactNode;
}): ReactElement {
  const Icon = draft.type === 'http' ? Cloud : Monitor;
  return (
    <div className="flex min-w-0 items-center gap-3.5 rounded-[20px] bg-muted px-4 py-3.5" data-server-card>
      <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-[15px] bg-primary/15 text-primary">
        <Icon className="size-[22px]" />
      </span>
      <div className="min-w-0 flex-1">
        <input
          value={draft.name}
          onChange={(event) => onName(event.target.value)}
          aria-label={t('connectorsSpace.add.nameLabel')}
          placeholder={t('connectorsSpace.add.namePlaceholder')}
          className="-ml-1.5 w-full min-w-0 rounded-lg border-0 bg-transparent px-1.5 py-px text-[16px] font-semibold outline-none hover:bg-foreground/[0.07] focus:bg-popover focus:ring-2 focus:ring-primary"
        />
        <p className="m-0 truncate text-[13px] text-muted-foreground">{children ?? whereItRuns(draft)}</p>
      </div>
    </div>
  );
}

function whereItRuns(draft: McpDraft): string {
  if (draft.type === 'stdio') {
    return draft.command.trim()
      ? t('connectorsSpace.add.localCommand', { command: draft.command.trim() })
      : t('connectorsSpace.add.local');
  }
  try {
    return t('connectorsSpace.add.onlineHost', { host: new URL(draft.url).hostname });
  } catch {
    return t('connectorsSpace.add.online');
  }
}

/** The values still to give: keys a description left out, and masked ones to replace. */
export function AskedFields({ draft, onChange, vault }: { draft: McpDraft; onChange: DraftChange; vault: boolean }): ReactElement | null {
  const pairs = draft.pairs.map((pair, index) => ({ pair, index })).filter(({ pair }) => pair.ask);
  const blanks = liveBlanks(draft);
  if (pairs.length === 0 && blanks.length === 0) return null;
  const keptHint = vault ? t('connectorsSpace.add.inVault') : undefined;
  return (
    <div className="flex flex-col gap-3.5">
      {pairs.map(({ pair, index }) => (
        <Field key={`pair-${index}`} label={pair.label ?? humanLabel(pair.name)} hint={pair.secret ? keptHint : undefined}>
          <input
            type={pair.secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={pair.value}
            placeholder={pair.kept ? t('connectorsSpace.add.kept') : t('connectorsSpace.add.pasteValue')}
            onChange={(event) => {
              const value = event.target.value;
              onChange((current) => ({ ...current, pairs: current.pairs.map((each, at) => (at === index ? { ...each, value } : each)) }));
            }}
            className={FIELD}
          />
        </Field>
      ))}
      {blanks.map((blank) => (
        <Field
          key={blank.token}
          label={blank.path ? t('connectorsSpace.add.folderOrFile') : humanLabel(blank.label)}
          hint={blank.secret && blank.sealed ? keptHint : undefined}
        >
          <input
            type={blank.secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={blank.value}
            placeholder={blank.kept ? t('connectorsSpace.add.kept') : t('connectorsSpace.add.pasteValue')}
            onChange={(event) => {
              const value = event.target.value;
              onChange((current) => ({ ...current, blanks: current.blanks.map((each) => (each.token === blank.token ? { ...each, value } : each)) }));
            }}
            className={FIELD}
          />
        </Field>
      ))}
    </div>
  );
}

export type ServerTab = 'essential' | 'connection' | 'details';

const TABS: readonly ServerTab[] = ['essential', 'connection', 'details'];

/** Fields the window cannot save without, counted by the tab that holds them. */
function missingOn(draft: McpDraft): Record<ServerTab, boolean> {
  return {
    essential: draft.pairs.some((pair) => pair.ask && !pair.value && !pair.kept)
      || liveBlanks(draft).some((blank) => !blank.value && !blank.kept),
    connection: draft.type === 'http' ? !draft.url.trim() : !draft.command.trim(),
    details: false,
  };
}

/** The tabs of a server's window. A dot marks the one that keeps the main button grey. */
export function ServerTabList({ draft }: { draft: McpDraft }): ReactElement {
  const missing = missingOn(draft);
  return (
    <TabsList aria-label={t('connectorsSpace.add.tabs.label')} className="h-auto shrink-0 justify-start gap-1 self-start bg-transparent p-0">
      {TABS.map((tab) => (
        <TabsTrigger
          key={tab}
          value={tab}
          data-server-tab={tab}
          className="h-8 gap-1.5 rounded-lg px-3.5 text-[13.5px] data-[state=active]:bg-muted data-[state=active]:shadow-none data-[state=inactive]:hover:bg-card data-[state=inactive]:hover:text-foreground"
        >
          {t(`connectorsSpace.add.tabs.${tab}`)}
          {missing[tab] && (
            <span data-tab-missing>
              <span aria-hidden className="block size-1.5 rounded-full bg-warning" />
              <span className="sr-only">{t('connectorsSpace.add.tabs.missing')}</span>
            </span>
          )}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

/**
 * One tab's content, the only part of the window that scrolls. It stays mounted
 * while hidden, so what was typed there survives a change of tab. `alone`: the
 * window has no tabs yet, and this is its plain content.
 */
export function ServerPanel({ tab, alone = false, taken = 0, children }: {
  tab: ServerTab;
  alone?: boolean;
  /** Height, in pixels, that optional content takes from the list of agents. */
  taken?: number;
  children: ReactNode;
}): ReactElement {
  return (
    <TabsContent
      value={tab}
      forceMount
      {...(alone ? { role: undefined, 'aria-labelledby': undefined, tabIndex: -1 } : {})}
      style={{ '--taken': `${taken}px` } as CSSProperties}
      // The list of agents keeps its own scroll, and shrinks so that the panel
      // around it has none to add. 820px is the height of the tabbed window.
      className="-mx-1.5 mt-0 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1.5 py-0.5 ring-offset-0 [scrollbar-width:thin] focus-visible:ring-inset focus-visible:ring-offset-0 data-[state=inactive]:hidden [&>*]:shrink-0 [&_[data-connector-access]_.overflow-y-auto]:max-h-[clamp(88px,calc(min(820px,100dvh_-_24px)_-_612px_-_var(--taken)),212px)]"
    >
      {children}
    </TabsContent>
  );
}

/** What the values asked for take of the first tab's height, in pixels. */
export function askedHeight(draft: McpDraft): number {
  return (draft.pairs.filter((pair) => pair.ask).length + liveBlanks(draft).length) * 85;
}

/** The command and its arguments as one line: kept as typed while it is typed. */
function CommandField({ draft, onChange }: { draft: McpDraft; onChange: DraftChange }): ReactElement {
  const stored = draft.command ? joinCommandLine([draft.command, ...draft.args]) : '';
  const [typed, setTyped] = useState<string | null>(null);
  const parsed = typed === null ? null : splitCommandLine(typed);
  // A draft replaced from outside (another paste) shows its own line.
  const current = typed !== null && parsed && (parsed[0] ?? '') === draft.command && parsed.slice(1).join('\u0000') === draft.args.join('\u0000')
    ? typed
    : stored;
  return (
    <Field label={t('connectorsSpace.add.command')}>
      <input
        value={current}
        spellCheck={false}
        autoComplete="off"
        placeholder="npx -y @modelcontextprotocol/server-filesystem" // i18n-exempt: sample command
        onChange={(event) => {
          const line = event.target.value;
          const [command = '', ...args] = splitCommandLine(line);
          setTyped(line);
          onChange((previous) => ({ ...previous, command, args }));
        }}
        className={FIELD}
      />
    </Field>
  );
}

/** The address or the command line, and the headers or variables, one per line. */
export function TransportFields({ draft, onChange }: { draft: McpDraft; onChange: DraftChange }): ReactElement {
  const http = draft.type === 'http';
  const set = (index: number, patch: Partial<McpPair>): void => onChange((current) => ({
    ...current,
    pairs: current.pairs.map((pair, at) => (at === index ? { ...pair, ...patch } : pair)),
  }));
  const title = http ? t('connectorsSpace.add.headers') : t('connectorsSpace.add.variables');
  return (
    <>
      <div role="group" aria-label={t('connectorsSpace.add.kind')} className="flex flex-wrap gap-2">
        {(['http', 'stdio'] as const).map((type) => (
          <button
            key={type}
            type="button"
            aria-pressed={draft.type === type}
            data-transport={type}
            onClick={() => onChange((current) => ({ ...current, type }))}
            className={cn('h-[31px] rounded-full px-3 text-[13px]', draft.type === type ? 'bg-primary/15 font-semibold text-primary' : 'bg-muted hover:bg-foreground/[0.08]')}
          >
            {type === 'http' ? t('connectorsSpace.add.online') : t('connectorsSpace.add.local')}
          </button>
        ))}
      </div>
      {http ? (
        <Field label={t('connectorsSpace.add.address')}>
          <input
            type="url"
            value={draft.url}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://mcp.example.com/mcp" // i18n-exempt: sample address
            onChange={(event) => { const url = event.target.value; onChange((current) => ({ ...current, url })); }}
            className={FIELD}
          />
        </Field>
      ) : <CommandField draft={draft} onChange={onChange} />}
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-1.5 flex w-full justify-between p-0 text-[13.5px] font-medium">
          <span>{title}</span>
          <small className="text-[13px] font-normal text-muted-foreground">{t('connectorsSpace.add.optional')}</small>
        </legend>
        <div className="flex flex-col gap-2">
          {draft.pairs.map((pair, index) => (pair.ask ? null : (
            <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] items-center gap-2" data-pair-row>
              <input
                value={pair.name}
                spellCheck={false}
                autoComplete="off"
                aria-label={t('connectorsSpace.add.pairName')}
                placeholder={t('connectorsSpace.add.pairName')}
                onChange={(event) => set(index, { name: event.target.value, secret: namesSecret(event.target.value) })}
                className={FIELD}
              />
              <input
                type={pair.secret ? 'password' : 'text'}
                value={pair.value}
                spellCheck={false}
                autoComplete="off"
                aria-label={t('connectorsSpace.add.pairValue')}
                placeholder={t('connectorsSpace.add.pairValue')}
                onChange={(event) => set(index, { value: event.target.value })}
                className={FIELD}
              />
              <button
                type="button"
                onClick={() => onChange((current) => ({ ...current, pairs: current.pairs.filter((_, at) => at !== index) }))}
                aria-label={t('connectorsSpace.add.removePair', { name: pair.name || String(index + 1) })}
                className="grid size-9 place-items-center rounded-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
          )))}
          <button
            type="button"
            onClick={() => onChange((current) => ({ ...current, pairs: [...current.pairs, emptyPair()] }))}
            className="inline-flex items-center gap-1.5 self-start rounded-lg text-[13.5px] font-medium text-primary"
          >
            <Plus aria-hidden className="size-4" />
            {http ? t('connectorsSpace.add.addHeader') : t('connectorsSpace.add.addVariable')}
          </button>
        </div>
      </fieldset>
    </>
  );
}
