/**
 * Routes of `@timon/updates`. Each declares who may call it:
 *
 *  - `GET /api/updates` — any signed-in caller: the banner, the lock screen of
 *    an ended beta build and `timon update status`. The offer is public and
 *    signed, and on a locked build it is a member's only way out, so no right
 *    beyond being signed in is asked. Never anonymous, even during first run;
 *  - `POST /api/updates/check` — a caller holding `settings:write`: it makes the
 *    daemon reach timon-ai.com now. Never anonymous. Its body is empty;
 *  - `GET /api/updates/missions` — a caller holding `settings` (read): how many
 *    missions an update would stop (docs/AUTO-UPDATE.md §6, P3). The desktop
 *    shell asks before it launches an installer and on its approval screen.
 *    Counts only, never an id, an agent or a title. Takes no query;
 *  - `GET /api/updates/notices` — any signed-in caller: the announcements of
 *    the signed notice feed this build shows now, for the notice cards. Public
 *    and signed like the offer, so no right beyond being signed in. Never
 *    anonymous. Takes no query.
 *
 * The update of the daemon's own machine (`remote.ts`), for an interface on
 * another computer:
 *
 *  - `GET /api/updates/remote` — a caller holding `settings` (read): where
 *    the download, the installation and the hand-over stand, and whether this
 *    host can be updated from here at all. Takes no query;
 *  - `POST /api/updates/remote/download` and `…/cancel` — `settings:write`:
 *    fetch (or stop fetching) the signed installer of this host into its data
 *    directory. Nothing is installed. Their body is empty;
 *  - `POST /api/updates/remote/install` and `…/apply` — `settings:write`, and
 *    a PERSON (a session, or a paired device relaying one): they install a
 *    system package and restart the daemon, which stops the missions. Neither
 *    a mission token nor the daemon token, which agents hold too: on the
 *    host, `timon upgrade` does it without these routes. Body
 *    `{ version, force? }`: the version the person saw, and `force` to go on
 *    while missions work (409 `missions_running` otherwise).
 *
 * The daemon token (CLI) passes the others as the operator it is. A browser
 * never holds it: the web app's proxy forwards the session cookie alone.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError, type ApiErrorBody } from '../../api-error.js';
import { forbidden, isPersonAuth, rejectIfDenied, requireAuth } from '../../users/identity.js';
import type { UpdateStatus } from './checker.js';
import type { RemoteNotice } from './notices-checker.js';
import { RemoteUpdateError, type RemoteUpdateState } from './remote.js';

const CheckBody = z.object({}).strict();
const NoQuery = z.object({}).strict();
const EmptyBody = z.object({}).strict();
const InstallBody = z.object({
  version: z.string().max(32).regex(/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/),
  force: z.boolean().optional(),
}).strict();

/** `working`: missions inside a turn, the work an update cuts short; `live`: every live mission process. */
export type MissionCount = { live: number; working: number };

export type RemoteUpdateApi = {
  state(): RemoteUpdateState;
  download(): RemoteUpdateState;
  cancel(): Promise<RemoteUpdateState>;
  install(input: { version: string; force: boolean }): Promise<RemoteUpdateState>;
  apply(input: { version: string; force: boolean }): Promise<RemoteUpdateState>;
};

export type UpdatesApi = {
  status(): UpdateStatus;
  check(): Promise<UpdateStatus>;
  missions(): MissionCount;
  notices(): RemoteNotice[];
  remote: RemoteUpdateApi;
};

/** Each code written out, so the webview's check finds a translation for every one. */
function remoteErrorBody(error: RemoteUpdateError): ApiErrorBody {
  switch (error.code) {
    case 'remote_update_unsupported': return apiError('remote_update_unsupported', error.message);
    case 'missions_running': return apiError('missions_running', error.message, { working: error.params.working, live: error.params.live });
    case 'no_offer': return apiError('no_offer', error.message);
    case 'update_in_progress': return apiError('update_in_progress', error.message);
    case 'not_downloaded': return apiError('not_downloaded', error.message);
    case 'nothing_to_apply': return apiError('nothing_to_apply', error.message);
  }
}

function sendRemoteError(res: Response, error: unknown): void {
  if (error instanceof RemoteUpdateError) {
    res.status(error.status).json(remoteErrorBody(error));
    return;
  }
  console.warn(`[updates] remote update failed: ${(error as Error).message}`);
  res.status(500).json(apiError('remote_update_failed', 'The update of this machine failed; see the daemon log.'));
}

/** A person at a screen: installing a package and restarting the daemon is never an agent's gesture. */
function rejectUnlessPerson(req: Request, res: Response): boolean {
  if (isPersonAuth(req.auth)) return false;
  return forbidden(req, res, {
    kind: 'scope',
    reason: 'installing an update on this machine is asked by a signed-in person',
    hint: 'sign in to Timon, or run `timon upgrade` on the machine',
  });
}

export function registerRoutes(app: Router, api: UpdatesApi): void {
  app.get('/api/updates', (req, res) => {
    if (!requireAuth(req, res)) return;
    res.json(api.status());
  });

  app.post('/api/updates/check', (req, res) => {
    if (!requireAuth(req, res)) return;
    if (rejectIfDenied(req, res, 'settings:write')) return;
    const body = CheckBody.safeParse(req.body ?? {});
    if (!body.success) { res.status(400).json(apiError('invalid_request', 'this route takes no body')); return; }
    // `check()` never throws: a failed check is a status, not an error.
    void api.check().then((status) => { res.json(status); });
  });

  app.get('/api/updates/missions', (req, res) => {
    if (!requireAuth(req, res)) return;
    if (rejectIfDenied(req, res, 'settings')) return;
    if (!NoQuery.safeParse(req.query).success) { res.status(400).json(apiError('invalid_request', 'this route takes no query')); return; }
    res.json(api.missions());
  });

  app.get('/api/updates/notices', (req, res) => {
    if (!requireAuth(req, res)) return;
    if (!NoQuery.safeParse(req.query).success) { res.status(400).json(apiError('invalid_request', 'this route takes no query')); return; }
    res.json({ notices: api.notices() });
  });

  app.get('/api/updates/remote', (req, res) => {
    if (!requireAuth(req, res)) return;
    if (rejectIfDenied(req, res, 'settings')) return;
    if (!NoQuery.safeParse(req.query).success) { res.status(400).json(apiError('invalid_request', 'this route takes no query')); return; }
    res.json(api.remote.state());
  });

  app.post('/api/updates/remote/download', (req, res) => {
    if (!requireAuth(req, res)) return;
    if (rejectIfDenied(req, res, 'settings:write')) return;
    if (!EmptyBody.safeParse(req.body ?? {}).success) { res.status(400).json(apiError('invalid_request', 'this route takes no body')); return; }
    try { res.json(api.remote.download()); } catch (error) { sendRemoteError(res, error); }
  });

  app.post('/api/updates/remote/cancel', (req, res) => {
    if (!requireAuth(req, res)) return;
    if (rejectIfDenied(req, res, 'settings:write')) return;
    if (!EmptyBody.safeParse(req.body ?? {}).success) { res.status(400).json(apiError('invalid_request', 'this route takes no body')); return; }
    api.remote.cancel().then((state) => { res.json(state); }, (error: unknown) => { sendRemoteError(res, error); });
  });

  for (const action of ['install', 'apply'] as const) {
    app.post(`/api/updates/remote/${action}`, (req, res) => {
      if (!requireAuth(req, res)) return;
      if (rejectIfDenied(req, res, 'settings:write')) return;
      if (rejectUnlessPerson(req, res)) return;
      const body = InstallBody.safeParse(req.body ?? {});
      if (!body.success) { res.status(400).json(apiError('invalid_request', 'expected { version, force? }')); return; }
      const input = { version: body.data.version, force: body.data.force === true };
      api.remote[action](input).then((state) => { res.json(state); }, (error: unknown) => { sendRemoteError(res, error); });
    });
  }
}
