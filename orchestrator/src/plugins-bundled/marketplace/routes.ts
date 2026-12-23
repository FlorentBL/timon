/**
 * Routes of `@timon/marketplace`, read-only, for the gallery's Discover tab,
 * the plugin and publisher pages of the app, `timon plugin search|info` and
 * the agents' `marketplace_search` / `marketplace_get` tools:
 *
 *  - anonymous → 401, even during first run;
 *  - a signed-in person (a browser session, or a paired device relaying one),
 *    the daemon token (the operator's CLI) and a mission token (an agent's
 *    tools) read them: the catalog is public and signed, the same for every
 *    account. Nothing here is per user, so nothing is scoped, and no right
 *    beyond being authenticated is asked.
 *
 *  - `GET /api/marketplace` — the catalog's state: online, origin, index held;
 *  - `GET /api/marketplace/plugins?q=&category=&channel=&limit=&offset=` —
 *    the catalog from the signed index, searched and filtered locally;
 *  - `GET /api/marketplace/plugins/:id` — a plugin's page, its signed index
 *    entry and the paths of its images;
 *  - `GET /api/marketplace/plugins/:id/icon`, `…/cover` and
 *    `…/screenshots/:index` — an image the page names, fetched by the daemon from the catalog's origin and
 *    checked (`plugins/marketplace/media.ts`); the request names no address;
 *  - `GET /api/marketplace/plugins/:id/versions` — its versions;
 *  - `GET /api/marketplace/plugins/:id/readme?v=` — its README (HTML sanitised
 *    by the site, to sanitise again before rendering);
 *  - `GET /api/marketplace/publishers/:handle` — a publisher's page.
 *
 * Every query goes through a strict zod schema; the ids are matched against
 * the catalog's grammar before anything is requested.
 *
 * One write route, and a stricter door than the others:
 *
 *  - `POST /api/marketplace/install` — `{ id, version?, channel? }`: downloads
 *    the archive the signed index names, checks it against the index, and
 *    stages it (with the children a bundle does not carry) in the gallery's
 *    staging area. Answers the preview(s), never installs: each token is then
 *    confirmed through `POST /api/plugins/-/install/confirm`, the gallery's
 *    one way in. A superadmin signed in to the app, or the operator's CLI
 *    (`timon plugin install`, the daemon token, which a mission never holds:
 *    `delegation-guard.ts`); anonymous 401, anyone else 403, a mission token
 *    included. An agent never installs: it sends the person to the plugin's
 *    page, where the person clicks. The body takes no address: the archive
 *    comes from the index, or not at all.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { PLUGIN_CATEGORIES } from '../../plugins/categories.js';
import { CHANNELS } from '../../plugins/marketplace/contract.js';
import { CatalogError, isPluginId } from '../../plugins/marketplace/client.js';
import { CatalogInstallError, type CatalogInstaller } from '../../plugins/marketplace/install.js';
import { PluginSourceError } from '../../plugins/install-sources.js';
import { forbidden, isPersonAuth, requireAuth } from '../../users/identity.js';
import { pluginInstallSourcesOf } from '../plugins/install-routes.js';
import { LIST_LIMIT_MAX, QUERY_MAX, type MarketplaceService, type MediaSlot } from './service.js';

const NoQuery = z.object({}).strict();
const ListQuery = z.object({
  q: z.string().max(QUERY_MAX).optional(),
  category: z.enum(PLUGIN_CATEGORIES).optional(),
  channel: z.enum(CHANNELS).optional(),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
}).strict();
const ReadmeQuery = z.object({ v: z.string().max(64).optional() }).strict();
/** `rev` follows the address in the page, so a browser asks again when it changes. */
const MediaQuery = z.object({ rev: z.string().max(64).optional() }).strict();
const InstallBody = z.object({
  id: z.string().refine(isPluginId),
  version: z.string().max(64).optional(),
  channel: z.enum(CHANNELS).optional(),
}).strict();

/**
 * A gesture that changes the code the daemon runs: a superadmin signed in to
 * the app, or the operator at their terminal (the daemon token: the CLI and the
 * MCP server never fall back to it inside a mission). A mission token, even one
 * a superadmin started, is refused, with the way an agent asks a person instead.
 */
export function requireCatalogOperator(req: Request, res: Response): boolean {
  if (!req.auth) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  if (req.auth.kind === 'daemon-token') return true;
  if (!isPersonAuth(req.auth) || !req.auth.isSuperadmin) {
    forbidden(req, res, {
      kind: 'operator',
      reason: 'only a superadmin signed in to the app, or the operator\'s terminal, may install or update a plugin from the catalog',
      hint: 'an agent never installs a plugin: send the person to the plugin page of the app, where they confirm the install',
    });
    return false;
  }
  return true;
}

function sendInstallFailure(res: Response, error: unknown): void {
  if (error instanceof CatalogInstallError) {
    res.status(error.status).json({ error: error.code, message: error.message, requires: error.requires });
    return;
  }
  if (error instanceof PluginSourceError) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  console.warn(`[marketplace] install: ${error instanceof Error ? error.message : String(error)}`);
  res.status(500).json({ error: 'install-failed', message: 'the plugin could not be staged — the daemon log has the details' });
}

/** 401 for no identity; a person, the operator's CLI or an agent's tools read the public catalog. */
export function requireCatalogReader(req: Request, res: Response): boolean {
  const auth = requireAuth(req, res);
  if (!auth) return false;
  if (isPersonAuth(auth) || auth.kind === 'daemon-token' || auth.kind === 'api-token') return true;
  res.status(403).json(apiError('catalog_reader_required', 'this credential does not read the plugin catalog'));
  return false;
}

/** 401 for no identity; a person or the operator's CLI. What is installed here is not an agent's to list. */
export function requirePersonOrOperator(req: Request, res: Response): boolean {
  const auth = requireAuth(req, res);
  if (!auth) return false;
  if (isPersonAuth(auth) || auth.kind === 'daemon-token') return true;
  res.status(403).json(apiError('person_required', 'only a signed-in person or the operator\'s terminal reads the plugin updates'));
  return false;
}

function badQuery(res: Response): void {
  res.status(400).json(apiError('invalid_request', 'invalid query'));
}

function sendFailure(res: Response, error: unknown): void {
  if (error instanceof CatalogError) {
    if (error.code === 'not_found') {
      res.status(404).json(apiError('marketplace_not_found', 'not in the plugin catalog'));
      return;
    }
    if (error.code === 'offline') {
      res.status(503).json(apiError('marketplace_offline', 'the plugin catalog is off'));
      return;
    }
  }
  // The cause stays in the daemon log: an address or a status is not the browser's business.
  res.status(502).json(apiError('marketplace_unavailable', 'the plugin catalog cannot be reached'));
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === 'string' ? value : '';
}

export function registerRoutes(app: Router, service: MarketplaceService, installer?: CatalogInstaller): void {
  if (installer) {
    app.post('/api/marketplace/install', (req, res) => {
      if (!requireCatalogOperator(req, res)) return;
      const body = InstallBody.safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({ error: 'invalid-body', message: 'expected `{ id, version?, channel? }`' });
        return;
      }
      const { id, ...opts } = body.data;
      res.setHeader('Cache-Control', 'no-store');
      installer.stage(id, opts, pluginInstallSourcesOf(req.app)).then(
        (staged) => { res.status(201).json(staged); },
        (error: unknown) => { sendInstallFailure(res, error); },
      );
    });
  }

  app.get('/api/marketplace', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    res.json(service.status());
  });

  app.get('/api/marketplace/plugins', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    const query = ListQuery.safeParse(req.query);
    if (!query.success) { badQuery(res); return; }
    res.json(service.list(query.data));
  });

  app.get('/api/marketplace/plugins/:id', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    const id = param(req, 'id');
    service.plugin(id).then(
      (answer) => { res.json({ ...answer, indexed: service.indexed(id), media: service.mediaPaths(id, answer.page) }); },
      (error: unknown) => { sendFailure(res, error); },
    );
  });

  const sendImage = (req: Request, res: Response, slot: MediaSlot): void => {
    if (!MediaQuery.safeParse(req.query).success) { badQuery(res); return; }
    service.image(param(req, 'id'), slot).then(
      (media) => {
        // As the covers of installed plugins: an SVG opened in a tab stays inert.
        res.set({
          'Content-Type': media.type,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          'Cache-Control': 'private, max-age=86400',
        });
        res.send(media.bytes);
      },
      (error: unknown) => { sendFailure(res, error); },
    );
  };

  app.get('/api/marketplace/plugins/:id/icon', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    sendImage(req, res, 'icon');
  });

  app.get('/api/marketplace/plugins/:id/cover', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    sendImage(req, res, 'cover');
  });

  app.get('/api/marketplace/plugins/:id/screenshots/:index', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    const index = param(req, 'index');
    if (!/^\d$/.test(index)) { badQuery(res); return; }
    sendImage(req, res, Number(index));
  });

  app.get('/api/marketplace/plugins/:id/versions', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    service.versions(param(req, 'id')).then((answer) => { res.json(answer); }, (error: unknown) => { sendFailure(res, error); });
  });

  app.get('/api/marketplace/plugins/:id/readme', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    const query = ReadmeQuery.safeParse(req.query);
    if (!query.success) { badQuery(res); return; }
    service.readme(param(req, 'id'), query.data.v ?? null).then((answer) => { res.json(answer); }, (error: unknown) => { sendFailure(res, error); });
  });

  app.get('/api/marketplace/publishers/:handle', (req, res) => {
    if (!requireCatalogReader(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    service.publisher(param(req, 'handle')).then((answer) => { res.json(answer); }, (error: unknown) => { sendFailure(res, error); });
  });
}
