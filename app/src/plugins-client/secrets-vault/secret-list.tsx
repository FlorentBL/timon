'use client';

/**
 * The Secrets page: one line per name, a sentence saying who receives it, the
 * date of its last use, and what needs the operator first. Colour is the
 * theme's tokens only; `primary` marks what asks for an action.
 */
import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { formatDate, formatRelativeTime } from '@/lib/intl';
import {
  attentionItems,
  describeGroup,
  filterGroups,
  lastUsedOf,
  withoutAttention,
  type AttentionItem,
  type SecretGroup,
} from '@/lib/secrets';
import type { VaultEnv } from './env';

/** Names shown before "N more": a vault of a hundred names stays a short page. */
const FIRST_SHOWN = 15;

export function sentenceOf(group: SecretGroup, env: VaultEnv): string {
  return describeGroup(group, t, { backendName: env.backendName, formatDay: (ms) => formatDate(ms, 'long') });
}

export function SecretList({
  groups,
  env,
  loading,
  onOpen,
  onNew,
  onExtend,
  footer,
}: {
  groups: SecretGroup[];
  env: VaultEnv;
  loading: boolean;
  onOpen: (name: string) => void;
  onNew: () => void;
  onExtend: (item: AttentionItem) => void;
  /** Rendered at the foot of the list, in its column. */
  footer?: React.ReactNode;
}): React.ReactElement {
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const attention = useMemo(() => attentionItems(groups), [groups]);
  const visible = useMemo(() => filterGroups(groups, query, (g) => sentenceOf(g, env)), [groups, query, env]);
  // While searching, the list answers the search: the section above would repeat it.
  const todo = query ? [] : attention;
  // A name shown under "to handle" is not repeated below it.
  const rest = withoutAttention(visible, todo);
  const shown = all || query ? rest : rest.slice(0, FIRST_SHOWN);

  return (
    <div className="mx-auto max-w-3xl">
      <div className="flex items-end gap-3">
        <div className="min-w-0">
          <h1 className="m-0 text-[20px] font-semibold">{t('secretsPage.title')}</h1>
          <p className="m-0 mt-1 text-[13.5px] text-muted-foreground">{t('secretsPage.subtitle')}</p>
        </div>
        <Button size="sm" className="ml-auto shrink-0" onClick={onNew}>
          {t('secretsPage.new')}
        </Button>
      </div>

      <div className="relative mt-7">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('secretsPage.search')}
          aria-label={t('secretsPage.search')}
          className="h-9 border-0 bg-muted pl-9 text-[13.5px]"
        />
      </div>

      {loading ? (
        <p className="mt-8 text-[13px] text-muted-foreground">{t('common.loading')}</p>
      ) : groups.length === 0 ? (
        <p className="mt-8 text-[13.5px] text-muted-foreground">{t('secretsPage.empty')}</p>
      ) : (
        <>
          {todo.length > 0 ? (
            <section className="mt-8" data-secrets-section="attention">
              <SectionTitle>{t('secretsPage.attention.title')}</SectionTitle>
              <ul className="m-0 flex list-none flex-col p-0">
                {todo.map((item) => (
                  <AttentionLine key={`${item.group.name}:${item.reason}`} item={item} env={env} onOpen={onOpen} onExtend={onExtend} />
                ))}
              </ul>
            </section>
          ) : null}

          {rest.length > 0 || todo.length === 0 ? (
            <section className="mt-8" data-secrets-section="all">
              <SectionTitle>{todo.length > 0 ? t('secretsPage.others') : t('secretsPage.all')}</SectionTitle>
              {rest.length === 0 ? (
                <p className="px-1 text-[13px] text-muted-foreground">{t('secretsPage.noMatch')}</p>
              ) : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {shown.map((group) => (
                    <SecretLine key={group.name} group={group} env={env} onOpen={onOpen} />
                  ))}
                </ul>
              )}
              {!all && !query && rest.length > FIRST_SHOWN ? (
                <button
                  type="button"
                  className="mt-1 rounded-md px-1 py-3 text-left text-[13px] text-muted-foreground hover:text-foreground"
                  onClick={() => setAll(true)}
                >
                  {t('secretsPage.more', { count: rest.length - FIRST_SHOWN })}
                </button>
              ) : null}
            </section>
          ) : null}
        </>
      )}

      {/* The page ends on a plain container: what else Timon keeps is linked from here. */}
      {footer ? <div className="mt-10" data-secrets-footer>{footer}</div> : null}
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <h2 className="m-0 mb-1 px-1 text-[12px] font-medium uppercase tracking-[0.07em] text-muted-foreground">{children}</h2>
  );
}

function SecretLine({ group, env, onOpen }: { group: SecretGroup; env: VaultEnv; onOpen: (name: string) => void }): React.ReactElement {
  const last = lastUsedOf(group);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(group.name)}
        className="flex w-full items-center gap-4 rounded-md px-1 py-3.5 text-left hover:bg-muted/60"
      >
        <span className="min-w-0 flex-1">
          {/* code-font: an environment variable name */}
          <span className="block break-all font-mono text-[13.5px] font-medium">{group.name}</span>
          <span className="mt-0.5 block text-[13px] text-muted-foreground">{sentenceOf(group, env)}</span>
        </span>
        {last !== null ? (
          <span className="shrink-0 whitespace-nowrap text-[12.5px] text-muted-foreground/80">{formatRelativeTime(last)}</span>
        ) : null}
      </button>
    </li>
  );
}

function AttentionLine({
  item,
  env,
  onOpen,
  onExtend,
}: {
  item: AttentionItem;
  env: VaultEnv;
  onOpen: (name: string) => void;
  onExtend: (item: AttentionItem) => void;
}): React.ReactElement {
  const detail =
    item.reason === 'unusable'
      ? t('secretsPage.attention.unusable', { backend: (item.backends ?? []).map(env.backendName).join(', ') })
      : item.reason === 'unopened'
      ? t('secretsPage.attention.unopened', {
          agent: item.agent ?? '',
          when: item.at ? formatRelativeTime(item.at) : '',
        })
      : item.reason === 'expiring'
        ? t('secretsPage.attention.expiring', { count: item.days ?? 1 })
        : t('secretsPage.attention.expired', { date: formatDate(item.at ?? 0, 'long') });
  return (
    <li className="flex items-center gap-4 rounded-md px-1 py-3.5">
      <div className="min-w-0 flex-1">
        {/* code-font: an environment variable name */}
        <div className="break-all font-mono text-[13.5px] font-medium">{item.group.name}</div>
        <div className="mt-0.5 text-[13px] text-muted-foreground">{detail}</div>
      </div>
      {item.reason === 'unusable' || item.reason === 'unopened' ? (
        <Button size="sm" variant="secondary" onClick={() => onOpen(item.group.name)}>
          {t(item.reason === 'unusable' ? 'secretsPage.attention.fix' : 'secretsPage.attention.open')}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => onExtend(item)}>
          {t('secretsPage.attention.extend')}
        </Button>
      )}
    </li>
  );
}
