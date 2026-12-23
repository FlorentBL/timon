/**
 * Routes of the plugin updates (CDC F-UPD-1 to F-UPD-4):
 *
 *  - `GET  /api/marketplace/updates` — the updates offered, their count for
 *    the navigation, the versions this daemon cannot run, and the per-plugin
 *    switches. A signed-in person, or the operator's CLI (`timon plugin outdated`);
 *  - `POST /api/marketplace/updates/check` — runs a check now;
 *  - `POST /api/marketplace/updates/:id/prepare` — downloads and stages an
 *    update: the gallery's preview, plus what the version adds. The person
 *    confirms it on `POST /api/plugins/-/install/confirm`, the gallery's own;
 *  - `PUT  /api/marketplace/updates/:id/auto` `{ enabled }` — the plugin's
 *    automatic updates;
 *  - `POST /api/marketplace/updates/:id/rollback` — puts the previous version back.
 *
 * Every route but the listing changes the code the daemon runs: a superadmin
 * signed in to the app, or the operator at their terminal (`timon plugin
 * update|rollback`, the daemon token), and nobody else (`requireCatalogOperator`).
 * Anonymous is 401; a mission token is 403 — an agent never updates a plugin
 * on its own. A prepared update is staged as a catalog package, so the CLI can
 * confirm it on the gallery's confirmation route.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError, type ApiErrorBody } from '../../api-error.js';
import { LicenseCapabilityError } from '../../license/capabilities.js';
import { PluginSourceError } from '../../plugins/install-sources.js';
import { isPluginId } from '../../plugins/marketplace/client.js';
import { requireCatalogOperator, requirePersonOrOperator } from './routes.js';
import { UpdateError, type MarketplaceUpdates, type UpdateErrorCode } from './updates.js';

const NoQuery = z.object({}).strict();
const NoBody = z.object({}).strict();
const AutoBody = z.object({ enabled: z.boolean() }).strict();

const STATUS: Record<UpdateErrorCode, number> = {
  not_installed: 404,
  no_update: 404,
  no_rollback: 404,
  offline: 503,
  network: 502,
  timeout: 502,
  redirect: 502,
  http_status: 502,
  too_large: 422,
  size_mismatch: 422,
  sha_mismatch: 422,
  not_a_package: 422,
  wrong_package: 422,
  install_failed: 409,
  // Never 401: the app reads it as a session that ended.
  license_required: 403,
  license_invalid: 403,
  license_inactive: 403,
  not_entitled: 403,
  not_configured: 503,
  license_unreachable: 503,
};

/**
 * Every code written out, never computed: `api-error-codes.test.ts` can only
 * check that a literal code has its English message.
 */
function updateErrorBody(error: UpdateError): ApiErrorBody {
  switch (error.code) {
    case 'not_installed': return apiError('update_not_installed', error.message);
    case 'no_update': return apiError('update_no_update', error.message);
    case 'no_rollback': return apiError('update_no_rollback', error.message);
    case 'offline': return apiError('update_offline', error.message);
    case 'network': return apiError('update_network', error.message);
    case 'timeout': return apiError('update_timeout', error.message);
    case 'redirect': return apiError('update_redirect', error.message);
    case 'http_status': return apiError('update_http_status', error.message);
    case 'too_large': return apiError('update_too_large', error.message);
    case 'size_mismatch': return apiError('update_size_mismatch', error.message);
    case 'sha_mismatch': return apiError('update_sha_mismatch', error.message);
    case 'not_a_package': return apiError('update_not_a_package', error.message);
    case 'wrong_package': return apiError('update_wrong_package', error.message);
    case 'install_failed': return apiError('update_install_failed', error.message);
    case 'license_required': return apiError('update_license_required', error.message);
    case 'license_invalid': return apiError('update_license_invalid', error.message);
    case 'license_inactive': return apiError('update_license_inactive', error.message);
    case 'not_entitled': return apiError('update_not_entitled', error.message);
    case 'not_configured': return apiError('update_not_configured', error.message);
    case 'license_unreachable': return apiError('update_license_unreachable', error.message);
  }
}

function licenseErrorBody(error: LicenseCapabilityError): ApiErrorBody {
  switch (error.code) {
    case 'plugin_composition_fixed': return apiError('plugin_composition_fixed', error.message);
    case 'single_superadmin_required': return apiError('single_superadmin_required', error.message);
    case 'user_limit': return apiError('user_limit', error.message);
    case 'free_incompatible': return apiError('free_incompatible', error.message);
    case 'free_account_restricted': return apiError('free_account_restricted', error.message);
    case 'license_required': return apiError('license_required', error.message);
  }
}

function sendFailure(res: Response, error: unknown, what: string): void {
  if (error instanceof UpdateError) {
    res.status(STATUS[error.code]).json(updateErrorBody(error));
    return;
  }
  if (error instanceof PluginSourceError) {
    res.status(error.status).json(apiError('update_not_installable', error.message));
    return;
  }
  if (error instanceof LicenseCapabilityError) {
    res.status(403).json(licenseErrorBody(error));
    return;
  }
  console.warn(`[marketplace] ${what}: ${error instanceof Error ? error.message : 'unknown error'}`);
  res.status(500).json(apiError('update_failed', 'the update failed — the daemon log has the details'));
}

/** The id of the path, or a 404 sent: an id outside the catalog grammar is never looked up. */
function pluginId(req: Request, res: Response): string | null {
  const id = req.params.id;
  if (typeof id === 'string' && isPluginId(id)) return id;
  res.status(404).json(apiError('update_not_installed', 'this plugin was not installed from the catalog'));
  return null;
}

export function registerUpdateRoutes(app: Router, updates: MarketplaceUpdates): void {
  app.get('/api/marketplace/updates', (req, res) => {
    if (!requirePersonOrOperator(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { res.status(400).json(apiError('invalid_request', 'invalid query')); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json(updates.list());
  });

  app.post('/api/marketplace/updates/check', (req, res) => {
    if (!requireCatalogOperator(req, res)) return;
    if (!NoBody.safeParse(req.body ?? {}).success) { res.status(400).json(apiError('invalid_request', 'expected an empty body')); return; }
    // Started inside a promise: a throw before the first await still reaches `sendFailure`.
    Promise.resolve().then(() => updates.check()).then((report) => { res.json({ report, ...updates.list() }); }, (error: unknown) => { sendFailure(res, error, 'check'); });
  });

  app.post('/api/marketplace/updates/:id/prepare', (req, res) => {
    if (!requireCatalogOperator(req, res)) return;
    if (!NoBody.safeParse(req.body ?? {}).success) { res.status(400).json(apiError('invalid_request', 'expected an empty body')); return; }
    const id = pluginId(req, res);
    if (!id) return;
    Promise.resolve().then(() => updates.prepare(id)).then((prepared) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(prepared);
    }, (error: unknown) => { sendFailure(res, error, `prepare ${id}`); });
  });

  app.put('/api/marketplace/updates/:id/auto', (req, res) => {
    if (!requireCatalogOperator(req, res)) return;
    const body = AutoBody.safeParse(req.body ?? {});
    if (!body.success) { res.status(400).json(apiError('invalid_request', 'expected `{ enabled: boolean }`')); return; }
    const id = pluginId(req, res);
    if (!id) return;
    try {
      updates.setAuto(id, body.data.enabled);
      res.json({ id, auto: body.data.enabled });
    } catch (error) { sendFailure(res, error, `auto ${id}`); }
  });

  app.post('/api/marketplace/updates/:id/rollback', (req, res) => {
    if (!requireCatalogOperator(req, res)) return;
    if (!NoBody.safeParse(req.body ?? {}).success) { res.status(400).json(apiError('invalid_request', 'expected an empty body')); return; }
    const id = pluginId(req, res);
    if (!id) return;
    Promise.resolve().then(() => updates.rollback(id)).then((done) => { res.json(done); }, (error: unknown) => { sendFailure(res, error, `rollback ${id}`); });
  });
}
