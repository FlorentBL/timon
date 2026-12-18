import type { Request } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { isBackendCoolingDown } from '../../backend-fallback.js';
import { missionLaunchBackend, resolveLaunchBackend } from '../../backends/account-launch.js';
import { backendBinaryAvailable } from '../../backends/binary-check.js';
import { backendCatalog, catalogBackend, type CatalogBackend } from '../../backends/catalog.js';
import { backendRunsMinimalPrompt } from '../../backends/registry.js';
import { providerSignedOut } from '../../backends/sign-in-state.js';
import { dbApi } from '../../db.js';
import { NativeBrowserError } from '../../native-browser-provider.js';
import { isPersonAuth } from '../../users/identity.js';
import { llmChoiceRefusal, overrideAuthority, type OverrideAuthority } from '../../users/privileged-overrides.js';

const model = z.strictObject({ backend: z.string().min(1).max(200), model: z.string().min(1).max(200) });
const choice = z.union([z.literal('off'), z.literal('inherit'), model]);
const body = z.strictObject({ value: choice });
type Choice = z.infer<typeof choice>;
export type PilotModel = z.infer<typeof model>;

function preference(ownerId: string): Choice {
  const stored = dbApi.userBrowserPilotGet(ownerId);
  if (stored) {
    try { return choice.parse(JSON.parse(stored)); } catch { /* Corrupt preferences cannot opt anyone in. */ }
  }
  return 'off';
}

function eligible(entry: CatalogBackend, ownerId: string, authority: OverrideAuthority): boolean {
  if (!backendRunsMinimalPrompt(entry.id) || !entry.models.length) return false;
  try {
    // A bare id can resolve to a different account. Offer that instance under its own name only.
    return resolveLaunchBackend(entry.id, ownerId).backend === entry.id
      && !llmChoiceRefusal({ backend: entry.id }, authority, 'Browser pilot');
  } catch { return false; }
}

export function pilotSettings(req: Request) {
  if (!isPersonAuth(req.auth) || !req.auth.user) {
    throw new NativeBrowserError(apiError('browser_sign_in_required', 'A signed-in account is required.'), 403);
  }
  const ownerId = req.auth.user.id;
  const authority = overrideAuthority(req);
  const backends = backendCatalog().filter((entry) => eligible(entry, ownerId, authority))
    .map(({ id, label, models }) => ({ id, label, models: models.map(({ slug, label, tier }) => ({ slug, label, tier })) }));
  if (req.method === 'POST') {
    const parsed = body.safeParse(req.body);
    const value = parsed.success ? parsed.data.value : null;
    if (!value || (typeof value === 'object' && !backends.some((entry) =>
      entry.id === value.backend && entry.models.some(({ slug }) => slug === value.model)))) {
      throw new NativeBrowserError(apiError('invalid_request', 'Choose an available browser model, inherit or off.'), 400);
    }
    dbApi.userBrowserPilotSet(ownerId, value === 'off' ? null : JSON.stringify(value));
  }
  return { value: preference(ownerId), backends };
}

export function resolvePilotModel(missionId: string, ownerId: string, authority: OverrideAuthority): PilotModel | null {
  const value = preference(ownerId);
  if (value === 'off') return null;
  const backend = value === 'inherit' ? missionLaunchBackend(missionId) : value.backend;
  if (!backend) return null;
  const entry = catalogBackend(backend);
  if (!entry || !eligible(entry, ownerId, authority)) return null;
  const selected = value === 'inherit'
    ? entry.models.filter((m) => m.tier === 'small').sort((a, b) => (a.presetRank ?? Infinity) - (b.presetRank ?? Infinity))[0]
    : entry.models.find((m) => m.slug === value.model);
  if (!selected || isBackendCoolingDown(backend) || !backendBinaryAvailable(backend) || providerSignedOut(backend)) return null;
  return { backend, model: selected.slug };
}
