import { modelPreferences, mergeModelPreferences, preferredModelSchema } from './model-preferences.js';
import { iconSchema } from './local-profiles.js';
import { z } from 'zod';
import { dbApi } from '../db.js';
import { activeProfiles, installedProfiles } from './registry.js';
import { accountCacheSlugs } from './catalog.js';
import { canBeManagedOutside, externallyManaged, forgetExternalStatus } from './externally-managed.js';
import { forgetProviderSignIn } from './sign-in-state.js';
import { backendAccountsChanged } from './accounts.js';

export const overlayPatchSchema = z.strictObject({
  models: z.array(preferredModelSchema).max(500).optional(),
  /** Slugs deleted from the list, built-in ones included. Explicit rather than
   *  inferred from what `models` omits, so a partial update deletes nothing. */
  removedModels: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  defaultModel: z.string().trim().min(1).max(200).nullable().optional(),
  disabled: z.boolean().optional(),
  label: z.string().trim().min(1).max(80).nullable().optional(),
  icon: iconSchema.nullable().optional(),
  brand: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).nullable().optional(),
  rank: z.number().int().min(0).max(10000).optional(),
  externallyManaged: z.boolean().optional(),
});

/** What was asked of the CLI no longer holds, and neither does what was read from its files. */
function setExternallyManaged(id: string, managed: boolean, disabled: boolean): void {
  if (externallyManaged(id) === managed) return;
  dbApi.setBackendExternallyManaged(id, managed, disabled);
  forgetExternalStatus(id);
  forgetProviderSignIn(id);
  backendAccountsChanged();
}

export function saveBackendOverlay(id: string, raw: unknown): void {
  const patch = overlayPatchSchema.parse(raw);
  const profile = installedProfiles().find((entry) => entry.id === id);
  if (!profile) throw new Error('Unknown backend');
  const active = activeProfiles();
  if (patch.disabled && active.some((entry) => entry.profile.id === id) && active.length === 1) {
    throw new Error('The last active backend cannot be disabled');
  }
  if (patch.externallyManaged && !canBeManagedOutside(id)) throw new Error('This provider has no CLI of its own to manage outside Timon');
  const previous = dbApi.listBackendOverlays().find((row) => row.id === id);
  const old = modelPreferences(id);
  const { models: inputModels, removedModels, defaultModel: inputDefault, externallyManaged: managed, ...fields } = patch;
  const disabledNow = !!(previous?.disabled ?? profile.disabled);
  // On its own, the switch leaves the rest of the overlay alone: saving it must not pin a default model.
  if (managed !== undefined && Object.keys(patch).length === 1) {
    setExternallyManaged(id, managed, disabledNow);
    activeProfiles();
    return;
  }
  const known = new Map((old?.models ?? []).map((model) => [model.slug, model]));
  // A model the account's own cache lists is the account's, not an addition by hand: stamped as
  // one, it would outlive the account dropping it (`currentBackends` keeps what `addedAt` marks).
  const account = inputModels ? accountCacheSlugs(id) : null;
  const models = inputModels?.map((model) => {
    if (model.icon) iconSchema.parse(model.icon);
    const addedAt = known.get(model.slug)?.addedAt
      ?? (profile.models.some((entry) => entry.slug === model.slug) || account?.has(model.slug) ? undefined : Date.now());
    return { ...model, addedAt };
  }) ?? old?.models ?? [];
  if (new Set(models.map((model) => model.slug)).size !== models.length) throw new Error('Duplicate model slug');
  // A slug typed back in revives it: the tombstone only covers what is absent.
  const listed = new Set(models.map((model) => model.slug));
  const removed = [...new Set([...(old?.removed ?? []), ...(removedModels ?? [])])].filter((slug) => !listed.has(slug));
  const visible = mergeModelPreferences(profile.models, null, models, removed).filter((model) => !model.hidden);
  const selected = inputDefault === undefined ? old?.defaultModel ?? profile.defaultModel : inputDefault;
  if (inputDefault && !visible.some((model) => model.slug === inputDefault)) throw new Error('The default model must be visible');
  const defaultModel = selected && visible.some((model) => model.slug === selected) ? selected : visible[0]?.slug ?? null;
  dbApi.saveBackendOverlay({
    id,
    label: previous?.label ?? null, icon: previous?.icon ?? null,
    brand: previous?.brand ?? null, rank: previous?.rank ?? null,
    models: JSON.stringify({ models, defaultModel, ...(removed.length ? { removed } : {}) }),
    ...fields,
    ...(fields.icon === null ? { icon: '' } : {}),
    ...(fields.brand === null ? { brand: '' } : {}),
    disabled: patch.disabled === undefined ? previous?.disabled ?? 0 : Number(patch.disabled),
    updated_at: Date.now(),
  });
  if (managed !== undefined) setExternallyManaged(id, managed, disabledNow);
  activeProfiles();
}
