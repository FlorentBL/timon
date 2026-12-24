'use client';

/**
 * A plugin's page before it is installed, built from its file alone: the same
 * frame as the page of any plugin (banner, tile, main action, tabs, details),
 * with what it asks for in plain sight above the tabs. A part whose data the
 * package does not carry is not there.
 *
 * README and changelog are texts of someone nobody here knows: rendered without
 * any raw HTML and without loading a picture (`authorMarkdownHtml`).
 */
import { useMemo, useState, type ReactElement } from 'react';
import { InstallAction, InstallConsents, InstallMeta, useInstallConsents, type InstallClick } from '@/components/plugin-install-consents';
import { PluginInstallTeam } from '@/components/plugin-install-team';
import { PluginSettingsFold } from '@/components/plugin-settings-fold';
import { AreaBackButton } from '@/components/plugins-area/area-nav';
import { READING_COLUMN } from '@/components/plugins-area/column';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { t } from '@/lib/i18n';
import { authorMarkdownHtml } from '@/lib/markdown';
import type { PluginPreview, PreviewText } from '@/lib/plugin-install';
import { cn } from '@/lib/utils';
import { Fact, Identifiers } from './parts';
import { PermissionsTab } from './permissions-tab';
import { pluginPlaces } from './places';
import { previewModel } from './preview-model';
import { AuthorText, PageAside, PageHeader, Showcase, type PageTab } from './view';

function PackageText({ text, testId }: { text: PreviewText; testId: string }): ReactElement {
  const html = useMemo(() => authorMarkdownHtml(text.text), [text.text]);
  return (
    <div className="flex flex-col gap-2">
      <AuthorText html={html} testId={testId} />
      {text.truncated && <p className="m-0 px-1 text-[12.5px] text-muted-foreground">{t('pluginsPage.install.textCut')}</p>}
    </div>
  );
}

function PackageFacts({ preview, signature }: { preview: PluginPreview; signature: string }): ReactElement {
  const { requires, webhooks } = preview;
  return (
    <>
      <Fact label={t('pluginsPage.install.facts.package')}><Identifiers values={[preview.pkg]} /></Fact>
      <Fact label={t('pluginsPage.install.facts.signature')}>{signature}</Fact>
      <Fact label={t('pluginsPage.install.source')}>{t(`pluginsPage.install.origin.${preview.origin}`)}</Fact>
      {requires && (
        <Fact label={t('pluginsPage.install.facts.api')}>
          {t('pluginsPage.install.facts.apiValue', { needed: requires.apiVersion, current: requires.daemonApiVersion })}
        </Fact>
      )}
      {requires?.node && <Fact label={t('pluginsPage.install.facts.node')}>{requires.node}</Fact>}
      {webhooks.length > 0 && <Fact label={t('pluginsPage.install.webhooks')}><Identifiers values={webhooks} /></Fact>}
      {/* A bundle's plugins have their own block above; an older daemon only names them. */}
      {preview.contains.length > 0 && !preview.children?.length && (
        <Fact label={t('pluginsPage.contains')}><Identifiers values={preview.contains} /></Fact>
      )}
    </>
  );
}

export function PluginInstallView({ preview, busy, notice, onInstall }: {
  preview: PluginPreview;
  busy: boolean;
  /** Why the page was read again (the daemon found it stale at the click). */
  notice: string | null;
  onInstall: InstallClick;
}): ReactElement {
  const consents = useInstallConsents({ preview, busy, active: true, onInstall });
  const model = useMemo(() => previewModel(preview), [preview]);
  const [tab, setTab] = useState<PageTab>('overview');

  const { readme = null, changelog = null, team = null } = preview;
  const presented = readme !== null || team !== null || model.slides.length > 0 || preview.settings.length > 0
    || pluginPlaces({ kinds: model.kinds, slots: model.slots, route: model.route }).length > 0;
  const tabs: PageTab[] = [
    ...(presented ? ['overview' as const] : []),
    // Of a refused manifest nothing is known, its permissions included.
    ...(preview.id !== null ? ['permissions' as const] : []),
    ...(changelog ? ['versions' as const] : []),
  ];
  const shown = tabs.includes(tab) ? tab : tabs[0] ?? 'overview';

  return (
    <div className={cn(READING_COLUMN, 'pt-5 min-[681px]:pb-16')} data-testid="plugin-install-page" data-origin={preview.origin}>
      <AreaBackButton />
      <div className="mt-4 flex flex-col gap-5 max-[680px]:pb-6">
        <PageHeader
          model={model}
          meta={<InstallMeta consents={consents} />}
          actions={<InstallAction consents={consents} className="max-[680px]:hidden" />}
        />
        {model.description && <p className="m-0 max-w-[62ch] text-[16.5px] leading-normal">{model.description}</p>}

        <InstallConsents consents={consents} notice={notice} page />

        <Tabs value={shown} onValueChange={(next) => setTab(next as PageTab)}>
          {tabs.length > 0 && (
            <TabsList className="h-auto max-w-full justify-start overflow-x-auto scrollbar-none rounded-xl bg-card">
              {tabs.map((name) => (
                <TabsTrigger key={name} value={name} className="gap-1.5 max-[480px]:gap-1 max-[480px]:px-1.5 max-[480px]:text-[12.5px]" data-tab={name}>
                  {t(`pluginsPlugin.tabs.${name}`)}
                  {name === 'permissions' && model.permissions.length > 0 && <span className="tabular-nums text-muted-foreground">{model.permissions.length}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          <div className={cn('mt-3 grid gap-6', tabs.length > 0 && 'lg:grid-cols-[minmax(0,1fr)_300px]')}>
            <div className="min-w-0 empty:hidden">
              <TabsContent value="overview" className="mt-0">
                <div className="flex flex-col gap-7" data-testid="page-tab-overview">
                  <Showcase model={model} text={readme && <PackageText text={readme} testId="page-readme" />} />
                  {team && <PluginInstallTeam team={team} />}
                  <PluginSettingsFold labels={preview.settings} />
                </div>
              </TabsContent>
              <TabsContent value="permissions" className="mt-0"><PermissionsTab model={model} view={null} /></TabsContent>
              <TabsContent value="versions" className="mt-0">
                {changelog && <PackageText text={changelog} testId="page-changelog" />}
              </TabsContent>
            </div>
            <PageAside model={model} page={null} view={null} tab={shown} facts={<PackageFacts preview={preview} signature={consents.signature.text} />} />
          </div>
        </Tabs>
      </div>
      {/* On a phone the action follows the reader down the page. */}
      <div className="sticky bottom-0 z-10 -mx-4 bg-background/95 px-4 pb-4 pt-3 backdrop-blur-sm min-[681px]:hidden" data-testid="install-bar">
        <InstallAction consents={consents} className="items-stretch text-center" />
      </div>
    </div>
  );
}
