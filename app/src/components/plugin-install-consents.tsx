'use client';

/**
 * "What this plugin asks for": everything a person agrees to, or is warned of,
 * BEFORE a third-party plugin is installed (TODO #332). The page of a file
 * (`plugin-page/install-view.tsx`) and the sheet of a catalog install or an
 * update (`plugin-install-dialog.tsx`) both show this one component, so an
 * agreement can never exist on one and be missing on the other.
 *
 * Everything comes from the daemon's preview: nothing of the package has run to
 * produce it, and nothing installs until the action is clicked.
 *
 * When the manifest names its secrets and hosts (`preview.vault`, TODO #599),
 * they are asked for by name and the confirmation sends back every line as
 * shown; otherwise it falls back to what the permissions open. A bundle also
 * shows each of its children, by id: what it launches, where it sends the voice
 * (TODO #673), and the secrets and hosts it names, with boxes of its own (TODO #660).
 *
 * A plugin declaring `missions:spawn` (`preview.spawn`) gets a "Start missions"
 * block: what it spends, the shared quota, and a box (unticked) when neither its
 * signature nor the configuration has decided already.
 *
 * Unsigned code (the package, or a child the bundle installs) is said twice:
 * with developer mode off, why it will not load and how to turn the mode on; and
 * the action always asks first, mode on or off, since a package installed while
 * the mode is off starts the moment the mode goes on. Developer mode is read
 * live, not from the preview, whose verdict was judged at staging. A pure team
 * pack holds no code: unsigned, it gets one line on its author instead.
 *
 * What a signature says is only ever read from the daemon's verdict (whose key
 * signed), never from a name the package writes; and it says who signed and that
 * nothing changed since, not who made the plugin.
 *
 * A plugin of the catalog (`preview.catalog`) adds its publisher and trust
 * level, the checks the daemon ran, and the plugins a bundle brings from the
 * catalog, confirmed on the same click. A `community` plugin is signed after
 * automated checks only: the sensitive permissions it (or a child) asks for get
 * a box of their own. Without it the action installs nothing: it says what is
 * missing and leads there, and the daemon refuses anyway.
 */
import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, ShieldAlert, ShieldCheck, ShieldX } from 'lucide-react';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { VoiceDestinationLines } from '@/components/dictation/voice-destination-lines';
import { CatalogPermissionLines, CatalogPublisher, PluginInstallCatalog } from '@/components/plugin-install-catalog';
import { PluginInstallChildren } from '@/components/plugin-install-children';
import { PluginInstallDeveloperMode } from '@/components/plugin-install-developer-mode';
import { Note } from '@/components/plugin-page/parts';
import { PluginSpawnConsent } from '@/components/plugin-spawn-consent';
import { PluginVaultConsent } from '@/components/plugin-vault-consent';
import { ProviderInstallConsent } from '@/components/provider-install-consent';
import { Button } from '@/components/ui/button';
import { useCapabilities } from '@/lib/capabilities';
import {
  DEVELOPER_MODE_TARGET, fetchDeveloperMode, previewHasUnsignedCode, setDeveloperMode, type DeveloperModeState,
} from '@/lib/developer-mode';
import { declarationLines, readDictationDecl } from '@/lib/dictation/destination';
import { t } from '@/lib/i18n';
import {
  childExecConsent,
  childVaultConsent,
  initialVaultTicks,
  installActionLabel,
  replacedCopyText,
  signatureSummary,
  unreviewedCatalogRisk,
  vaultConsent,
  vaultConsentLines,
  type ChildExecConsent,
  type ChildVaultConsent,
  type PluginPreview,
  type VaultConsent,
  type VaultTicks,
} from '@/lib/plugin-install';
import { spawnTickable } from '@/lib/plugin-spawn';
import { pathsToAuthorize } from '@/lib/providers';
import { openSettingsFromAnywhere } from '@/lib/settings-navigation';
import { isPureTeam } from '@/lib/team-packs';
import { cn } from '@/lib/utils';

/** The click that installs, with every agreement as it was shown and ticked. */
export type InstallClick = (
  preview: PluginPreview,
  authorizeExec?: string[],
  vault?: VaultConsent,
  execChildren?: ChildExecConsent[],
  vaultChildren?: ChildVaultConsent[],
  approveSpawn?: boolean,
  acknowledgeUnreviewed?: boolean,
) => void;

export type InstallConsentsValue = {
  preview: PluginPreview;
  busy: boolean;
  /** Turning developer mode on is in flight. */
  switching: boolean;
  developer: DeveloperModeState | null;
  enableDeveloperMode: () => void;
  openDeveloperSettings: () => void;
  unsignedCode: boolean;
  unsignedLoads: boolean | undefined;
  unsignedWillLoad: boolean;
  pureTeam: boolean;
  signature: ReturnType<typeof signatureSummary>;
  risk: ReturnType<typeof unreviewedCatalogRisk>;
  authorizable: string[];
  allow: boolean;
  setAllow: (value: boolean) => void;
  allowSpawn: boolean;
  setAllowSpawn: (value: boolean) => void;
  accepted: boolean;
  setAccepted: (value: boolean) => void;
  ticks: VaultTicks | null;
  tick: (kind: 'secrets' | 'hosts', key: string, value: boolean) => void;
  allowedChildren: Readonly<Record<string, boolean>>;
  allowChild: (id: string, value: boolean) => void;
  tickedChildren: Readonly<Record<string, VaultTicks>>;
  tickChild: (id: string, ticks: VaultTicks) => void;
  /** The click came before a mandatory box: said beside the action. */
  missing: boolean;
  confirm: () => Promise<void>;
  /** Leads to what is asked, where a refusal is explained. */
  lead: () => void;
  section: RefObject<HTMLElement | null>;
  acceptBox: RefObject<HTMLInputElement | null>;
};

/** Where every agreement of one preview stands. Boxes are tied to its token: a refreshed preview starts again from its own defaults. */
export function useInstallConsents({ preview, busy, active, onInstall, onLeave }: {
  preview: PluginPreview;
  busy: boolean;
  /** On screen: developer mode is read then. */
  active: boolean;
  onInstall: InstallClick;
  /** Called before Settings open, by a surface they would open under. */
  onLeave?: () => void;
}): InstallConsentsValue {
  const { token } = preview;
  // Accepting a provider's programs is its own act, off until the person ticks it.
  const [allow, setAllow] = useState(false);
  // So is letting it start missions: unticked for every new preview.
  const [allowSpawn, setAllowSpawn] = useState(false);
  // So is accepting the sensitive permissions of a plugin no person reviewed.
  const [accepted, setAccepted] = useState(false);
  const [missing, setMissing] = useState(false);
  const [vaultTicks, setVaultTicks] = useState<{ token: string; ticks: VaultTicks } | null>(null);
  // The boxes of a bundle's providers, one per child, never shared.
  const [childAllow, setChildAllow] = useState<{ token: string; ids: Record<string, boolean> } | null>(null);
  // And for each child's secrets and hosts, by id.
  const [childTicks, setChildTicks] = useState<{ token: string; ids: Record<string, VaultTicks> } | null>(null);
  useEffect(() => { setAllow(false); setAllowSpawn(false); setAccepted(false); setMissing(false); }, [token]);

  const caps = useCapabilities();
  // Developer mode as the daemon applies it now, read again when Settings changed it over this page.
  const known = caps?.developer.unsignedPlugins;
  const [developer, setDeveloper] = useState<DeveloperModeState | null>(null);
  const [switching, setSwitching] = useState(false);
  const unsignedCode = previewHasUnsignedCode(preview);
  useEffect(() => {
    if (!active || !unsignedCode) return;
    let live = true;
    fetchDeveloperMode().then((state) => { if (live) setDeveloper(state); }).catch(() => { /* the link to Settings stays */ });
    return () => { live = false; };
  }, [active, unsignedCode, token, known]);

  const section = useRef<HTMLElement | null>(null);
  const acceptBox = useRef<HTMLInputElement | null>(null);

  const named = preview.vault ?? null;
  const ticks = named ? (vaultTicks?.token === token ? vaultTicks.ticks : initialVaultTicks(named)) : null;
  const children = preview.children ?? [];
  const allowedChildren = childAllow?.token === token ? childAllow.ids : {};
  const tickedChildren = childTicks?.token === token ? childTicks.ids : {};
  const authorizable = preview.provider ? pathsToAuthorize(preview.provider.binaries) : [];
  const unsignedLoads = developer?.effective ?? known;
  const rootLoads = preview.signature.state === 'unsigned' && preview.signature.loads;
  const pureTeam = isPureTeam(preview.kind);
  const summary = signatureSummary(preview.signature, unsignedLoads);
  const unsignedWillLoad = unsignedCode && (unsignedLoads ?? rootLoads);
  const risk = unreviewedCatalogRisk(preview);

  const enableDeveloperMode = async (): Promise<void> => {
    setSwitching(true);
    try {
      setDeveloper(await setDeveloperMode(true));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitching(false);
    }
  };

  const lead = (): void => {
    const target = section.current;
    target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    target?.focus({ preventScroll: true });
  };

  const confirm = async (): Promise<void> => {
    if (busy || switching || !preview.installable) return;
    if (risk.sensitive.length > 0 && !accepted) {
      setMissing(true);
      acceptBox.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      acceptBox.current?.focus({ preventScroll: true });
      return;
    }
    // Nothing installs without an explicit yes: Escape, a click outside or no
    // confirmation host on the page all answer no.
    if (unsignedCode && !pureTeam && !(await confirmAction({
      title: t('pluginsPage.install.unsignedConfirm.title', { name: preview.label ?? preview.pkg }),
      description: t(unsignedWillLoad ? 'pluginsPage.install.unsignedConfirm.body' : 'pluginsPage.install.unsignedConfirm.bodyOff'),
      confirmLabel: t('pluginsPage.install.unsignedConfirm.confirm'),
      cancelLabel: t('pluginsPage.install.cancel'),
      destructive: true,
    }))) return;
    onInstall(
      preview,
      preview.provider && allow ? authorizable : undefined,
      named && ticks ? vaultConsent(named, ticks) : undefined,
      childExecConsent(children, allowedChildren),
      childVaultConsent(children, tickedChildren),
      spawnTickable(preview.spawn) && allowSpawn,
      risk.sensitive.length > 0 && accepted,
    );
  };

  return {
    preview,
    busy,
    switching,
    developer,
    enableDeveloperMode: () => { void enableDeveloperMode(); },
    openDeveloperSettings: () => { onLeave?.(); openSettingsFromAnywhere(DEVELOPER_MODE_TARGET); },
    unsignedCode,
    unsignedLoads,
    unsignedWillLoad,
    pureTeam,
    // A pure team pack that will load is simply unsigned: it needs no developer mode, having no code.
    signature: pureTeam && rootLoads ? { tone: summary.tone, text: t('pluginsPage.team.unsigned') } : summary,
    risk,
    authorizable,
    allow,
    setAllow,
    allowSpawn,
    setAllowSpawn,
    accepted,
    setAccepted: (value) => { setAccepted(value); setMissing(false); },
    ticks,
    tick: (kind, key, value) => {
      if (ticks) setVaultTicks({ token, ticks: { ...ticks, [kind]: { ...ticks[kind], [key]: value } } });
    },
    allowedChildren,
    allowChild: (id, value) => setChildAllow({ token, ids: { ...allowedChildren, [id]: value } }),
    tickedChildren,
    tickChild: (id, next) => setChildTicks({ token, ids: { ...tickedChildren, [id]: next } }),
    missing,
    confirm,
    lead,
    section,
    acceptBox,
  };
}

const SIGNATURE_TEXT = { ok: 'text-success', warn: 'text-warning', danger: 'text-destructive' } as const;
const SIGNATURE_ICON = { ok: ShieldCheck, warn: ShieldAlert, danger: ShieldX } as const;

/** Under the name, on the page and on the sheet: its author when it names one, its version, whose signature it bears. */
export function InstallMeta({ consents }: { consents: InstallConsentsValue }): ReactElement {
  const { preview, signature } = consents;
  const Icon = SIGNATURE_ICON[signature.tone];
  return (
    <>
      {preview.author && <span>{t('pluginsPage.by', { name: preview.author })}</span>}
      <span className="tabular-nums">{preview.version}</span>
      <span className={cn('inline-flex items-center gap-1 text-xs font-medium', SIGNATURE_TEXT[signature.tone])} data-testid="install-signature">
        <Icon className="h-3 w-3 shrink-0" aria-hidden />
        {signature.text}
      </span>
    </>
  );
}

/** The one main action, and under it what stops it: a refusal, or a box to tick first. Both lead to the place. */
export function InstallAction({ consents, className }: { consents: InstallConsentsValue; className?: string }): ReactElement {
  const { preview, busy, switching, missing } = consents;
  return (
    <span className={cn('flex flex-col items-end gap-1.5', className)}>
      <Button disabled={!preview.installable || busy || switching} onClick={() => { void consents.confirm(); }} data-testid="install-action">
        {busy ? t('pluginsPage.install.installing') : installActionLabel(preview)}
      </Button>
      {!preview.installable && (
        <button type="button" className="text-[12.5px] text-destructive underline-offset-4 hover:underline" onClick={consents.lead} data-testid="install-blocked">
          {t('pluginsPage.install.blocked')}
        </button>
      )}
      {preview.installable && missing && (
        <span className="text-[12.5px] text-warning" role="alert" data-testid="install-missing">{t('pluginsPage.install.toAccept')}</span>
      )}
    </span>
  );
}

export function InstallConsents({ consents, notice, page = false }: {
  consents: InstallConsentsValue;
  /** Why the preview was read again (the daemon found it stale at the click), or what an update adds. */
  notice?: string | null;
  /** On a page: the blocks stand two by two on the page's own surface. */
  page?: boolean;
}): ReactElement {
  const { preview, busy, switching, ticks, unsignedCode, unsignedWillLoad, unsignedLoads, pureTeam, risk } = consents;
  const named = preview.vault ?? null;
  const children = preview.children ?? [];
  const dictation = preview.kind.includes('dictation') ? readDictationDecl(preview.dictation) : null;
  const vault = vaultConsentLines(preview.permissions, named);
  const names = named !== null && (named.secrets.length > 0 || named.hosts.length > 0);
  const replaced = replacedCopyText(preview);
  const childrenReplacing = children.filter((child) => child.state === 'install' && child.replaces);
  const surface = page ? 'bg-card' : 'bg-muted/40';

  return (
    <section
      ref={consents.section}
      tabIndex={-1}
      className="flex scroll-mt-24 flex-col gap-2.5 outline-none"
      aria-labelledby={`install-asks-${preview.token}`}
      data-testid="install-consents"
    >
      <h2 id={`install-asks-${preview.token}`} className={cn('m-0 font-semibold', page ? 'text-[16px]' : 'text-[13.5px]')}>{t('pluginsPage.install.asks')}</h2>

      {notice && <Note role="alert" testId="install-notice">{notice}</Note>}
      {preview.manifestError && <Note tone="red" role="alert">{t('pluginsPage.install.manifestRefused', { reason: preview.manifestError })}</Note>}
      {preview.engineError && <Note tone="red" role="alert">{t('pluginsPage.install.nodeEngineRefused', { reason: preview.engineError })}</Note>}
      {preview.blocked === 'already-installed' && <Note tone="red" role="alert" testId="already-installed">{t('pluginsPage.install.errors.already-installed')}</Note>}
      {preview.signature.state === 'tampered' && <Note tone="red" role="alert">{t('pluginsPage.install.tamperedHint')}</Note>}
      {unsignedCode && !unsignedWillLoad && (
        <PluginInstallDeveloperMode
          state={consents.developer}
          busy={busy || switching}
          onEnable={consents.enableDeveloperMode}
          onOpenSettings={consents.openDeveloperSettings}
        />
      )}

      <VoiceDestinationLines lines={dictation ? declarationLines(dictation) : []} />

      {preview.catalog && (
        <Block surface={surface}><PluginInstallCatalog catalog={preview.catalog} bundled={preview.catalogChildren ?? []} /></Block>
      )}
      {/* From the catalog, publisher and permissions are said above. */}
      {!preview.catalog && preview.standing && <CatalogPublisher publisher={preview.standing.publisher} trust={preview.standing.trust} />}

      {/* Columns, not a grid: blocks of unequal heights leave no hole. A block alone keeps the whole width. */}
      <div className={cn('flex flex-col gap-2.5 empty:hidden', page && 'lg:block lg:has-[>:nth-child(2)]:columns-2 lg:[&>*:not(:last-child)]:mb-2.5')}>
        {/* Of a refused manifest nothing is known: "it asks for nothing" would be a claim. */}
        {!preview.catalog && preview.id !== null && (
          <Block surface={surface}>
            <p className="m-0 text-[13px] font-medium">{t('pluginsPlugin.permissions.summary')}</p>
            <CatalogPermissionLines permissions={preview.permissions} sensitive={preview.standing?.sensitive ?? preview.sensitive ?? []} />
          </Block>
        )}

        {preview.provider && (
          <Block surface={surface}>
            <ProviderInstallConsent provider={preview.provider} authorizable={consents.authorizable} allow={consents.allow} busy={busy} onAllow={consents.setAllow} />
          </Block>
        )}

        {preview.spawn && (
          <Block surface={surface}>
            <PluginSpawnConsent spawn={preview.spawn} allow={consents.allowSpawn} busy={busy} onAllow={consents.setAllowSpawn} />
          </Block>
        )}

        {/* The tallest block, last: the columns balance. */}
        {(names || vault.length > 0) && (
          <Block surface={surface}>
            {named && ticks && names && (
              <PluginVaultConsent vault={named} pluginId={preview.id ?? ''} ticks={ticks} busy={busy} onTick={consents.tick} />
            )}
            {vault.length > 0 && (
              <div className="space-y-1 text-[13px] leading-relaxed" data-testid="vault-consent">
                {!named && <p className="m-0 font-medium">{t('pluginsPage.install.vault.title')}</p>}
                {vault.map((line) => (
                  <p key={line.key} className={cn('m-0', line.warn ? 'text-destructive' : 'text-muted-foreground')}>{t(line.key)}</p>
                ))}
              </div>
            )}
          </Block>
        )}
      </div>

      {children.length > 0 && (
        <Block surface={surface}>
          <PluginInstallChildren
            items={children}
            allowed={consents.allowedChildren}
            vaultTicks={consents.tickedChildren}
            busy={busy}
            unsignedLoads={unsignedLoads}
            onAllow={consents.allowChild}
            onVaultTick={consents.tickChild}
          />
        </Block>
      )}

      {(replaced || preview.replaces || childrenReplacing.length > 0 || preview.licenseRequired) && (
        <Block surface={surface}>
          {replaced && <p className="m-0" data-testid={preview.updatesUnsigned ? 'updates-unsigned' : 'replaced-copy'}>{replaced}</p>}
          {preview.replaces && (
            <p className="m-0 text-destructive" data-testid="replaces-package">{t('pluginsPage.install.replacesPackage', { pkg: preview.replaces })}</p>
          )}
          {childrenReplacing.map((child) => (
            <p key={child.id} className="m-0 text-destructive" data-testid="child-replaces-package" data-replaced-child={child.id}>
              {t('pluginsPage.install.childReplacesPackage', { id: child.label ?? child.id, pkg: child.replaces ?? '' })}
            </p>
          ))}
          {preview.licenseRequired && <p className="m-0">{t('pluginsPage.install.licenseRequired')}</p>}
        </Block>
      )}

      {pureTeam && preview.signature.state === 'unsigned' && (
        <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">{t('pluginsPage.team.unsignedNote')}</p>
      )}

      <Disclaimer consents={consents} surface={surface} />

      {risk.sensitive.length > 0 && (
        <div className="space-y-2 rounded-2xl bg-destructive/10 px-4 py-3.5 text-[13px] leading-relaxed" data-testid="unreviewed-risk">
          <div className="flex gap-2.5 text-destructive">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <div className="space-y-1">
              <p className="m-0 font-semibold">{t('pluginsPage.catalog.unreviewedRisk.title')}</p>
              <p className="m-0">{t('pluginsPage.catalog.unreviewedRisk.body')}</p>
            </div>
          </div>
          <CatalogPermissionLines permissions={risk.sensitive} sensitive={risk.sensitive} />
          <label className="flex items-start gap-2">
            <input
              ref={consents.acceptBox}
              type="checkbox"
              className="mt-0.5"
              checked={consents.accepted}
              disabled={busy}
              onChange={(e) => consents.setAccepted(e.target.checked)}
              data-testid="accept-unreviewed"
            />
            <span>{t('pluginsPage.catalog.unreviewedRisk.accept')}</span>
          </label>
        </div>
      )}
    </section>
  );
}

function Block({ surface, children }: { surface: string; children: ReactNode }): ReactElement {
  return <div className={cn('min-w-0 break-inside-avoid space-y-2 rounded-2xl px-4 py-3.5 text-[13px] leading-relaxed', surface)}>{children}</div>;
}

/**
 * How far Timon answers for this code. Each catalog level says what Timon did
 * with it: built it, reviewed it, or only checked and signed it. A signed file
 * says whose key signed it. Anything else, a child without a signature
 * included, is third-party code nobody here vouches for.
 */
function Disclaimer({ consents, surface }: { consents: InstallConsentsValue; surface: string }): ReactElement {
  const { preview, risk, unsignedCode } = consents;
  // An update has the publisher's standing, without the catalog sheet's checks.
  const trust = preview.catalog?.trust ?? preview.standing?.trust;
  const signer = !trust && preview.signature.state === 'signed' ? preview.signature.signer : undefined;
  const calm = signer === 'timon' && !unsignedCode;
  const Icon = calm ? ShieldCheck : AlertTriangle;
  return (
    <div
      className={cn(
        'flex gap-2.5 rounded-2xl px-4 py-3.5 text-[13px] leading-relaxed',
        calm ? surface : 'bg-amber-500/10 text-amber-900 dark:text-amber-200',
      )}
      data-testid="install-disclaimer"
      data-signer={signer}
      data-unverified={risk.unreviewed ? 'true' : undefined}
    >
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', calm && 'text-success')} aria-hidden />
      <div className="space-y-1">
        {trust && (
          <>
            <p className="m-0 font-semibold">{t(`pluginsPage.catalog.disclaimerTitle.${trust}`)}</p>
            <p className="m-0">{t(`pluginsPage.catalog.disclaimer.${trust}`)}</p>
            {risk.unreviewed && !risk.rootUnreviewed && <p className="m-0">{t('pluginsPage.catalog.unverifiedChild')}</p>}
          </>
        )}
        {signer && (
          <>
            <p className="m-0 font-semibold">{t(`pluginsPage.install.signedBy.${signer}.title`)}</p>
            <p className="m-0">{t(`pluginsPage.install.signedBy.${signer}.body`)}</p>
          </>
        )}
        {!trust && (!signer || unsignedCode) && (
          <>
            <p className="m-0 font-semibold">{t('pluginsPage.install.disclaimerTitle')}</p>
            <p className="m-0">{t('pluginsPage.install.disclaimer')}</p>
          </>
        )}
      </div>
    </div>
  );
}
