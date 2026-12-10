/**
 * Routes of `@timon/marketplace`, read-only, for the gallery's Discover tab
 * and the plugin and publisher pages of the app. All of them answer a
 * signed-in PERSON only: a browser session, or a paired device relaying one.
 *
 *  - anonymous → 401, even during first run;
 *  - the daemon token, a mission token → 403 `person_required`: the browser
 *    never holds the daemon token (the app's proxy forwards the session
 *    cookie alone), and an agent reaches the catalog through its own tools;
 *  - no right beyond being signed in: the catalog is public and signed, the
 *    same for every account. Nothing here is per user, so nothing is scoped.
 *
 *  - `GET /api/marketplace` — the catalog's state: online, origin, index held;
 *  - `GET /api/marketplace/plugins?q=&channel=&limit=&offset=` — the catalog
 *    from the signed index, searched locally;
 *  - `GET /api/marketplace/plugins/:id` — a plugin's page and its signed index entry;
 *  - `GET /api/marketplace/plugins/:id/versions` — its versions;
 *  - `GET /api/marketplace/plugins/:id/readme?v=` — its README (HTML sanitised
 *    by the site, to sanitise again before rendering);
 *  - `GET /api/marketplace/publishers/:handle` — a publisher's page.
 *
 * Every query goes through a strict zod schema; the ids are matched against
 * the catalog's grammar before anything is requested.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { CHANNELS } from '../../plugins/marketplace/contract.js';
import { CatalogError } from '../../plugins/marketplace/client.js';
import { isPersonAuth, requireAuth } from '../../users/identity.js';
import { LIST_LIMIT_MAX, QUERY_MAX, type MarketplaceService } from './service.js';

const NoQuery = z.object({}).strict();
const ListQuery = z.object({
  q: z.string().max(QUERY_MAX).optional(),
  channel: z.enum(CHANNELS).optional(),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
}).strict();
const ReadmeQuery = z.object({ v: z.string().max(64).optional() }).strict();

/** 401 for no identity, 403 for an identity that is not a person. */
export function requirePerson(req: Request, res: Response): boolean {
  if (!requireAuth(req, res)) return false;
  if (isPersonAuth(req.auth)) return true;
  res.status(403).json(apiError('person_required', 'only a signed-in person reads the plugin catalog'));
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

export function registerRoutes(app: Router, service: MarketplaceService): void {
  app.get('/api/marketplace', (req, res) => {
    if (!requirePerson(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    res.json(service.status());
  });

  app.get('/api/marketplace/plugins', (req, res) => {
    if (!requirePerson(req, res)) return;
    const query = ListQuery.safeParse(req.query);
    if (!query.success) { badQuery(res); return; }
    res.json(service.list(query.data));
  });

  app.get('/api/marketplace/plugins/:id', (req, res) => {
    if (!requirePerson(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    const id = param(req, 'id');
    service.plugin(id).then(
      (answer) => { res.json({ ...answer, indexed: service.indexed(id) }); },
      (error: unknown) => { sendFailure(res, error); },
    );
  });

  app.get('/api/marketplace/plugins/:id/versions', (req, res) => {
    if (!requirePerson(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    service.versions(param(req, 'id')).then((answer) => { res.json(answer); }, (error: unknown) => { sendFailure(res, error); });
  });

  app.get('/api/marketplace/plugins/:id/readme', (req, res) => {
    if (!requirePerson(req, res)) return;
    const query = ReadmeQuery.safeParse(req.query);
    if (!query.success) { badQuery(res); return; }
    service.readme(param(req, 'id'), query.data.v ?? null).then((answer) => { res.json(answer); }, (error: unknown) => { sendFailure(res, error); });
  });

  app.get('/api/marketplace/publishers/:handle', (req, res) => {
    if (!requirePerson(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { badQuery(res); return; }
    service.publisher(param(req, 'handle')).then((answer) => { res.json(answer); }, (error: unknown) => { sendFailure(res, error); });
  });
}
