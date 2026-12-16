/**
 * `/api/plugins/-/account-links` — where a person answers a plugin's request
 * to act for their account (`ctx.accountLinks`, API 33), sees the links held
 * for them, and ends one.
 *
 * Authentication is explicit on every route: a browser session of this
 * machine (`isSessionAuth`). The daemon token, a mission's token, an API token
 * and a paired device are refused: consenting to a plugin acting for an
 * account is a gesture of the person in front of this screen, never something
 * an agent or a relay does. These routes are the core's, never the plugin's:
 * nothing the plugin serves receives the click that accepts.
 *
 *  - `GET` lists the caller's own links; `?scope=all` lists every account's,
 *    for a superadmin only. `?plugin=<id>` narrows to one plugin.
 *  - `POST /:linkId/accept` and `/decline` answer a pending request. Only its
 *    holder does: an administrator who asked for someone else cannot answer
 *    in their place, and anyone else reads the link as not found.
 *  - `POST /:linkId/revoke` ends a waiting or accepted link: its holder, or a
 *    superadmin (who sees them all). Anyone else reads it as not found.
 *
 * Every answer is the link as the core describes it (subject, actions worded
 * by the core's screens, the plugin's sentence as a quote), never a value of
 * the plugin's.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import {
  acceptAccountLink, declineAccountLink, getAccountLinkRow, listAccountLinkRows, PluginAccountLinkError,
  projectAccountLink, revokeAccountLink, type AccountLinkRow,
} from '../../plugins/account-links-store.js';
import { auditRequest } from '../../users/audit-actor.js';
import { forbidden, isSessionAuth } from '../../users/identity.js';

const BASE = '/api/plugins/-/account-links';

const linkIdSchema = z.uuid();
const listQuerySchema = z.strictObject({
  scope: z.enum(['mine', 'all']).optional(),
  plugin: z.string().regex(/^[a-z0-9-]{3,40}$/).optional(),
});
// No field: the holder answers the request as the core shows it, and changes nothing of it.
const answerSchema = z.strictObject({});

type Person = { id: string; isSuperadmin: boolean };

/** A person signed in from a browser session of this machine, or a 401/403 already sent. */
function sessionPerson(req: Request, res: Response): Person | null {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.auth) {
    res.status(401).json({ error: 'unauthorized' });
    return null;
  }
  if (!isSessionAuth(req.auth) || !req.auth.user) {
    forbidden(req, res, { kind: 'operator', reason: 'a plugin\'s account links are handled by a person signed in from a browser session of this machine' });
    return null;
  }
  return { id: req.auth.user.id, isSuperadmin: req.auth.isSuperadmin === true };
}

function view(row: AccountLinkRow) {
  return { ...projectAccountLink(row), pluginId: row.plugin_id };
}

/** A literal code per refusal, so the screens word each one in the reader's language. */
function refusal(err: PluginAccountLinkError): [number, ReturnType<typeof apiError>] {
  switch (err.code) {
    case 'link_not_found': return [404, apiError('account_link_not_found', err.message)];
    case 'forbidden': return [409, apiError('account_link_already_accepted', err.message)];
    case 'link_revoked': return [409, apiError('account_link_ended', err.message)];
    case 'link_expired': return [409, apiError('account_link_expired', err.message)];
    case 'account_inactive': return [409, apiError('account_link_account_inactive', err.message)];
    case 'quota_exceeded': return [409, apiError('account_link_quota_exceeded', err.message)];
    case 'invalid': return [400, apiError('account_link_invalid', err.message)];
    default: return [409, apiError('account_link_refused', err.message)];
  }
}

function refuse(res: Response, err: unknown): void {
  if (err instanceof PluginAccountLinkError) {
    const [status, body] = refusal(err);
    res.status(status).json(body);
    return;
  }
  console.error('[account-links] request failed:', err instanceof Error ? err.name : 'error');
  res.status(500).json(apiError('account_link_failed', 'the account link could not be changed'));
}

/** The link `req.params.linkId` names, or a 400/404 already sent. */
function linkParam(req: Request, res: Response): string | null {
  const parsed = linkIdSchema.safeParse(req.params.linkId);
  if (!parsed.success) {
    res.status(404).json(apiError('account_link_not_found', 'no link has this id'));
    return null;
  }
  return parsed.data;
}

function emptyBody(req: Request, res: Response): boolean {
  const body: unknown = req.body ?? {};
  if (answerSchema.safeParse(body).success) return true;
  res.status(400).json(apiError('invalid_body', 'this route takes no field'));
  return false;
}

export function registerAccountLinkRoutes(router: Router): void {
  router.get(BASE, (req, res) => {
    const person = sessionPerson(req, res); if (!person) return;
    const query = listQuerySchema.safeParse(req.query);
    if (!query.success) return void res.status(400).json(apiError('invalid_query', 'unknown or invalid filter'));
    const all = query.data.scope === 'all';
    if (all && !person.isSuperadmin) {
      forbidden(req, res, { kind: 'operator', reason: 'only a superadmin lists every account\'s links' });
      return;
    }
    const rows = listAccountLinkRows({
      ...(all ? {} : { userId: person.id }),
      ...(query.data.plugin ? { pluginId: query.data.plugin } : {}),
    });
    res.json({ links: rows.map(view) });
  });

  for (const [answer, decide] of [['accept', acceptAccountLink], ['decline', declineAccountLink]] as const) {
    router.post(`${BASE}/:linkId/${answer}`, (req, res) => {
      const person = sessionPerson(req, res); if (!person) return;
      const linkId = linkParam(req, res); if (!linkId) return;
      if (!emptyBody(req, res)) return;
      try {
        // The store takes the clicking account as the only one allowed to
        // answer: an administrator's session answers nothing for someone else.
        const row = decide(linkId, person.id);
        auditRequest(req, `plugin.account_link.${answer}`, `link:${row.id} plugin:${row.plugin_id}`);
        res.json({ link: view(row) });
      } catch (err) {
        refuse(res, err);
      }
    });
  }

  router.post(`${BASE}/:linkId/revoke`, (req, res) => {
    const person = sessionPerson(req, res); if (!person) return;
    const linkId = linkParam(req, res); if (!linkId) return;
    if (!emptyBody(req, res)) return;
    const row = getAccountLinkRow(linkId);
    const holder = row?.user_id === person.id;
    if (!row || (!holder && !person.isSuperadmin)) {
      res.status(404).json(apiError('account_link_not_found', 'no link has this id'));
      return;
    }
    try {
      const changed = revokeAccountLink(row, holder ? 'holder' : 'superadmin');
      if (changed) auditRequest(req, 'plugin.account_link.revoke', `link:${row.id} plugin:${row.plugin_id} user:${row.user_id}`);
      res.json({ revoked: changed, link: view(getAccountLinkRow(row.id) ?? row) });
    } catch (err) {
      refuse(res, err);
    }
  });
}
