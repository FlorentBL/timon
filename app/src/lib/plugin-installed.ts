/**
 * What the Installed screen says and does beyond the rows: why a plugin needs
 * a look, what a new version brings in one line, and applying the updates that
 * ask for nothing new.
 */
import { t } from './i18n';
import { addedByUpdate, type PreparedUpdate } from './marketplace';
import { stagedCatalogChildren, unreviewedCatalogRisk, type InstallOutcome, type PluginPreview } from './plugin-install';
import type { PluginView } from './plugin-view';

/** The daemon's `skipped:<code>` refusals that have a sentence of their own. */
const REFUSALS = new Set([
  'unsigned', 'tampered', 'unlicensed', 'api-version', 'node-engine', 'manifest', 'duplicate-id',
  'forbidden-inject', 'import', 'migration',
]);

/**
 * Why the plugin is listed to check, in plain words. A revocation keeps the
 * sentence of the card, which quotes the reason Timon gave; a refusal with no
 * sentence here reads as the daemon wrote it. The plugin's page has the detail.
 */
export function attentionReason(view: PluginView): string | null {
  const reason = view.installed?.reason ?? '';
  if (view.state !== 'blocked') return view.card.signed === false ? t('pluginsInstalled.reason.unchecked') : null;
  if (view.revoked) return view.refusal;
  if (view.installed?.state === 'failed' && !reason.startsWith('skipped:')) return t('pluginsInstalled.reason.failed');
  const code = reason.replace(/^skipped:/, '');
  return REFUSALS.has(code) ? t(`pluginsInstalled.reason.${code}`) : view.refusal;
}

/** The first line of a version's notes, without its markdown. */
export function releaseNoteLine(notes: string | null | undefined): string | null {
  const lines = (notes ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const line = lines.find((candidate) => !candidate.startsWith('#')) ?? lines[0];
  if (!line) return null;
  const plain = line
    .replace(/^(#{1,6}\s+|[-*+]\s+|\d+\.\s+)/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .trim();
  return plain || null;
}

/**
 * Whether confirming this update would grant something the person has not
 * agreed to: what the daemon's own automatic update refuses (permissions,
 * hosts, programs, secrets, slots), plus what only a person can accept on the
 * sheet (an unreviewed package, an unsigned one, new packages of a bundle).
 */
export function needsAgreement(prepared: PreparedUpdate): boolean {
  const { diff, preview } = prepared;
  return diff.requiresConsent
    || addedByUpdate(diff).length > 0
    || unreviewedCatalogRisk(preview).sensitive.length > 0
    || stagedCatalogChildren(preview).length > 0
    || preview.signature.state === 'unsigned';
}

export type UpdateOutcome = { kind: 'done' } | { kind: 'consent' } | { kind: 'failed'; message: string };

export type UpdateDeps = {
  prepare: (id: string) => Promise<PreparedUpdate>;
  confirm: (token: string) => Promise<InstallOutcome>;
  discard: (preview: PluginPreview) => void;
};

/** One update, applied only if it asks for nothing new. Never throws. */
export async function applyWithoutNewAgreement(id: string, deps: UpdateDeps): Promise<UpdateOutcome> {
  let preview: PluginPreview | null = null;
  try {
    const prepared = await deps.prepare(id);
    preview = prepared.preview;
    if (!preview.installable) {
      deps.discard(preview);
      return { kind: 'failed', message: preview.manifestError ?? preview.engineError ?? t('pluginsInstalled.updateNotInstallable') };
    }
    if (needsAgreement(prepared)) {
      deps.discard(preview);
      return { kind: 'consent' };
    }
    // The token alone: no program, secret, host or mission right travels with it.
    const outcome = await deps.confirm(preview.token);
    if (outcome.ok) return { kind: 'done' };
    return { kind: 'failed', message: t('pluginsInstalled.updateRefused', { reason: outcome.refused ?? '' }) };
  } catch (err) {
    if (preview) deps.discard(preview);
    return { kind: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
}

export type PendingUpdate = {
  id: string;
  version: string;
  /** As the listing knows it: `required` is left for the person without downloading anything. */
  consent: 'required' | 'none' | 'unknown';
};

/** One after the other: a failure or an agreement to give stops nothing after it. */
export async function updateInTurn(
  pending: readonly PendingUpdate[],
  deps: UpdateDeps,
  on: { start: (item: PendingUpdate) => void; end: (item: PendingUpdate, outcome: UpdateOutcome) => Promise<void> | void },
): Promise<void> {
  for (const item of pending) {
    on.start(item);
    const outcome: UpdateOutcome = item.consent === 'required' ? { kind: 'consent' } : await applyWithoutNewAgreement(item.id, deps);
    await on.end(item, outcome);
  }
}
