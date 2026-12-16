/**
 * Routes of the automatic pairing and of the settings shared between profiles. Each says who it admits:
 *  - the pairing PAGES (`pages/*`): anyone on the loopback, read-only static files (the gate adds a strict CSP);
 *  - the EXTENSION without a token yet: `autopair` (a one-time code bound to a profile folder is the credential),
 *    `autopair/requests` (asks; gets nothing until a person approves) and its `claim` (a secret only the asker holds);
 *  - the pairing PAGE: `autopair/absent` (same origin, the code is the credential);
 *  - the EXTENSION on its token: `agents-settings` (the shared settings);
 *  - the unauthenticated `hello`: the product's name only, so the extension's welcome screen can find Timon;
 *  - a SIGNED-IN PERSON (session or paired device): `pair-requests` to list and decide the requests, `profiles` (states and
 *    the "add to this profile" action) and `autonomy` (the one switch for the agents); an ADMINISTRATOR for `everywhere`, which
 *    writes or removes the browsers' external-extension entry.
 * Never the daemon token, a mission token or an anonymous request for anything that creates or reads a credential.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { dbApi } from '../../db.js';
import { extensionGrant } from '../../chrome-extension/auth.js';
import { autopairHtml, autopairScript, installHtml } from '../../chrome-extension/autopair-page.js';
import {
  claimPairRequest, createPairRequest, decidePairRequest, listPairRequests, markAutopairAbsent, PairRequestLimitError, redeemAutopairCode,
} from '../../chrome-extension/autopair.js';
import { folderOfProfileKey, rememberPairedProfile } from '../../chrome-extension/autonomous.js';
import { isKnownExtensionId } from '../../chrome-extension/extension-id.js';
import {
  autonomyConsent, ConsentRequiredError, getSharedSettings, putSharedSettings, setAutonomyByPerson, SHARED_BLOCKED_MAX,
} from '../../chrome-extension/shared-settings.js';
import { addExtensionToProfile, installPageUrl, openPairingPages, profileSetupList } from '../../chrome-extension/autonomous.js';
import { connectEverywhere, disconnectEverywhere, EverywhereError, everywhereStatus } from '../../chrome-extension/everywhere.js';
import type { ExternalExtensionsIo } from '../../host/chrome-external-extensions.js';
import type { ChromeEnv } from '../../host/chrome-profiles.js';
import { EXTENSION_NAME_MAX, extensionIdOfOrigin } from '../../chrome-extension/store.js';
import { isAppRelayRequest } from '../../http-peer.js';
import { auditIp } from '../../users/audit-actor.js';
import { requireAuth } from '../../users/identity.js';
import { checkThrottle } from '../../users/login-throttle.js';
import { noteAuthFailure, sendThrottled, throttleKeys } from '../../users/throttle-http.js';

const name = z.string().trim().min(1).max(EXTENSION_NAME_MAX).regex(/^[^\p{Cc}]+$/u);
const profileKey = z.string().regex(/^[\w-]{16,100}$/);
const AutopairBody = z.object({ code: z.string().min(1).max(64), profile_key: profileKey, name: name.optional() }).strict();
const RequestBody = z.object({ profile_key: profileKey, label: name.optional() }).strict();
const ClaimBody = z.object({ secret: z.string().regex(/^[0-9a-f]{48}$/) }).strict();
const AbsentBody = z.object({ code: z.string().min(1).max(64) }).strict();
const DecideBody = z.object({ decision: z.enum(['allow', 'deny']), name: name.optional() }).strict();
const SITE = /^[a-z0-9.-]{1,253}$/;
const SharedBody = z.object({
  settings: z.object({
    enabled: z.boolean().optional(),
    ask: z.boolean().optional(),
    javascript: z.boolean().optional(),
    blocked: z.record(z.string().regex(SITE), z.object({ agent: z.string().max(64).optional(), at: z.string().max(40).optional() }).strict())
      .refine((o) => Object.keys(o).length <= SHARED_BLOCKED_MAX, 'too many blocked sites').optional(),
  }).strict(),
}).strict();

const invalid = (res: Response): void => {
  res.status(400).json(apiError('invalid_request', 'invalid request'));
};

/** A signed-in person's gesture: not a mission, not the extension itself. */
function personOf(req: Request, res: Response): { id: string } | null {
  if (!requireAuth(req, res)) return null;
  const auth = req.auth!;
  if (auth.kind === 'api-token' || auth.kind === 'chrome-extension' || !auth.user) {
    res.status(403).json(apiError('extension_pairing_person_only', 'Approving a pairing is a person\'s gesture.'));
    return null;
  }
  return { id: auth.user.id };
}

const AddProfileBody = z.object({ id: z.string().regex(/^[\w-]{1,40}\|[\w .-]{1,64}$/) }).strict();
const AutonomyBody = z.object({ enabled: z.boolean(), consent: z.boolean().optional() }).strict();

/** Changes to the browsers of this computer: a superadmin's gesture, signed in. Never a mission, the extension, or another account. */
function administratorOf(req: Request, res: Response): { id: string } | null {
  const who = personOf(req, res);
  if (!who) return null;
  if (!req.auth?.isSuperadmin) {
    res.status(403).json(apiError('administrator_only', 'Changing the browsers of this computer is for an administrator.'));
    return null;
  }
  return who;
}

export function registerPairingRoutes(app: Router, everywhere: { ctx?: ChromeEnv; io?: ExternalExtensionsIo } = {}): void {
  // ── Pages ────────────────────────────────────────────────────────────────

  app.get('/api/chrome-extension/pages/autopair', (_req, res) => { res.type('html').send(autopairHtml()); });
  app.get('/api/chrome-extension/pages/install', (_req, res) => { res.type('html').send(installHtml()); });
  app.get('/api/chrome-extension/pages/autopair.js', (_req, res) => { res.type('application/javascript').send(autopairScript()); });

  // The extension's welcome screen looks for Timon on the usual ports with this: no credential, nothing but the product's name.
  // Through the app's relay, `pairing` is false: the extension would otherwise take the app's port for a local daemon and offer
  // a local pairing that the relay refuses (no autopair route, `pair` wants a remote origin). Remote pairing never asks `hello`.
  app.get('/api/chrome-extension/hello', (req, res) => { res.json({ product: 'timon', pairing: !isAppRelayRequest(req) }); });

  app.post('/api/chrome-extension/autopair/absent', (req, res) => {
    const body = AbsentBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res);
    res.json({ ok: markAutopairAbsent(body.data.code) });
  });

  // ── The extension redeems a code the daemon issued for its profile ───────

  app.post('/api/chrome-extension/autopair', (req, res) => {
    const keys = throttleKeys(req, 'chrome-extension-pair', null);
    const verdict = checkThrottle(keys);
    if (!verdict.allowed) return sendThrottled(res, verdict);
    const body = AutopairBody.safeParse(req.body ?? {});
    const extensionId = extensionIdOfOrigin(req.headers.origin);
    if (!body.success || !extensionId) return invalid(res);
    const refuse = () => {
      noteAuthFailure(req, keys);
      res.status(401).json(apiError('invalid_code', 'invalid_code'));
    };
    // Another extension of the same browser cannot use a code, even a valid one.
    if (!isKnownExtensionId(extensionId)) return refuse();
    const outcome = redeemAutopairCode(body.data.code, extensionId, body.data.name ?? 'Chrome', body.data.profile_key, folderOfProfileKey);
    if (!outcome.ok) {
      // The key is not on disk yet: tell the extension to ask again in a moment, without counting a failure.
      if (outcome.reason === 'retry') { res.status(409).json(apiError('profile_unverified', 'profile_unverified')); return; }
      return refuse();
    }
    rememberPairedProfile(outcome.row.id, outcome.browserKey, outcome.profileDir, body.data.profile_key, body.data.name ?? 'Chrome');
    dbApi.insertAuditLog({ userId: outcome.row.user_id, action: 'chrome_extension.autopair', target: `extension:${extensionId}`, ip: auditIp(req) });
    res.status(201).json({ id: outcome.row.id, token: outcome.token, extension_id: extensionId });
  });

  // ── The extension asks; a person decides ─────────────────────────────────

  app.post('/api/chrome-extension/autopair/requests', (req, res) => {
    const keys = throttleKeys(req, 'chrome-extension-pair', null);
    const verdict = checkThrottle(keys);
    if (!verdict.allowed) return sendThrottled(res, verdict);
    const body = RequestBody.safeParse(req.body ?? {});
    const extensionId = extensionIdOfOrigin(req.headers.origin);
    if (!body.success || !extensionId) return invalid(res);
    if (!isKnownExtensionId(extensionId)) { noteAuthFailure(req, keys); res.status(403).json(apiError('extension_unknown', 'this extension is not Timon\'s')); return; }
    try {
      const made = createPairRequest(extensionId, body.data.profile_key, body.data.label ?? 'Chrome');
      res.status(201).json({ id: made.id, secret: made.secret, expires_at: made.expiresAt });
    } catch (err) {
      if (err instanceof PairRequestLimitError) { res.status(429).json(apiError('pair_requests_limit', 'Too many pairing requests are waiting. Decide them first.')); return; }
      throw err;
    }
  });

  app.post('/api/chrome-extension/autopair/requests/:id/claim', (req, res) => {
    const keys = throttleKeys(req, 'chrome-extension-pair', null);
    const verdict = checkThrottle(keys);
    if (!verdict.allowed) return sendThrottled(res, verdict);
    const body = ClaimBody.safeParse(req.body ?? {});
    const extensionId = extensionIdOfOrigin(req.headers.origin);
    if (!body.success || !extensionId) return invalid(res);
    const result = claimPairRequest(String(req.params.id), body.data.secret, extensionId);
    if (result.status === 'gone') { noteAuthFailure(req, keys); res.status(404).json(apiError('pair_request_not_found', 'pair_request_not_found')); return; }
    if (result.status === 'approved') {
      dbApi.insertAuditLog({ userId: result.row.user_id, action: 'chrome_extension.autopair_claim', target: `extension:${extensionId}`, ip: auditIp(req) });
      res.json({ status: 'approved', id: result.row.id, token: result.token, extension_id: extensionId });
      return;
    }
    res.json({ status: result.status });
  });

  app.get('/api/chrome-extension/pair-requests', (req, res) => {
    if (!personOf(req, res)) return;
    res.json({ requests: listPairRequests() });
  });

  app.post('/api/chrome-extension/pair-requests/:id', (req, res) => {
    const who = personOf(req, res);
    if (!who) return;
    const body = DecideBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res);
    const ok = decidePairRequest(String(req.params.id), who.id, body.data.decision === 'allow', body.data.name ?? '');
    if (!ok) { res.status(404).json(apiError('pair_request_not_found', 'This request was already decided or has expired.')); return; }
    dbApi.insertAuditLog({ userId: who.id, action: `chrome_extension.pair_request_${body.data.decision}`, target: `request:${String(req.params.id)}`, ip: auditIp(req) });
    res.json({ ok: true });
  });

  // ── "Add to all my profiles": the browsers' own external-extension entry, written for every Chromium browser here ──

  app.get('/api/chrome-extension/everywhere', async (req, res) => {
    if (!personOf(req, res)) return;
    res.json(await everywhereStatus(everywhere));
  });

  app.post('/api/chrome-extension/everywhere', async (req, res) => {
    const who = administratorOf(req, res);
    if (!who) return;
    try {
      const { watching: _watching, ...status } = await connectEverywhere(who.id, everywhere);
      dbApi.insertAuditLog({ userId: who.id, action: 'chrome_extension.add_everywhere', target: `browsers:${status.browsers.length}`, ip: auditIp(req) });
      res.json(status);
    } catch (err) {
      if (err instanceof EverywhereError) { res.status(409).json(err.code === 'no_store_id' ? apiError('no_extension_source', err.message) : apiError('no_browser', err.message)); return; }
      throw err;
    }
  });

  app.delete('/api/chrome-extension/everywhere', async (req, res) => {
    const who = administratorOf(req, res);
    if (!who) return;
    const status = await disconnectEverywhere(everywhere);
    dbApi.insertAuditLog({ userId: who.id, action: 'chrome_extension.remove_everywhere', target: 'browsers', ip: auditIp(req) });
    res.json(status);
  });

  // ── The one screen of the app: every profile with its state, one action each, one switch for the agents ──

  app.get('/api/chrome-extension/profiles', async (req, res) => {
    const who = personOf(req, res);
    if (!who) return;
    const page = installPageUrl();
    res.json({ profiles: profileSetupList(who.id), install: { store: page.store, url: page.url }, everywhere: await everywhereStatus(everywhere) });
  });

  app.post('/api/chrome-extension/profiles/add', (req, res) => {
    const who = personOf(req, res);
    if (!who) return;
    const body = AddProfileBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res);
    const job = addExtensionToProfile(who.id, body.data.id);
    if (!job) { res.status(404).json(apiError('profile_not_found', 'This browser profile was not found on this computer.')); return; }
    if (job.started) dbApi.insertAuditLog({ userId: who.id, action: 'chrome_extension.add_profile', target: 'profile', ip: auditIp(req) });
    res.status(202).json({ started: job.started });
  });

  app.get('/api/chrome-extension/autonomy', (req, res) => {
    const who = personOf(req, res);
    if (!who) return;
    const state = getSharedSettings(who.id);
    res.json({ enabled: state?.settings.enabled !== false, consented_at: autonomyConsent(who.id) });
  });

  app.put('/api/chrome-extension/autonomy', (req, res) => {
    const who = personOf(req, res);
    if (!who) return;
    const body = AutonomyBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res);
    try {
      const state = setAutonomyByPerson(who.id, body.data.enabled, body.data.consent === true);
      dbApi.insertAuditLog({ userId: who.id, action: body.data.enabled ? 'chrome_extension.autonomy_on' : 'chrome_extension.autonomy_off', target: 'all-profiles', ip: auditIp(req) });
      res.json({ enabled: state.settings.enabled, consented_at: autonomyConsent(who.id) });
    } catch (err) {
      if (err instanceof ConsentRequiredError) { res.status(400).json(apiError('consent_required', 'Read and accept what agents may do in Chrome first.')); return; }
      throw err;
    }
  });

  app.post('/api/chrome-extension/connect-profiles', async (req, res) => {
    const who = personOf(req, res);
    if (!who) return;
    const result = await openPairingPages(who.id);
    dbApi.insertAuditLog({ userId: who.id, action: 'chrome_extension.connect_profiles', target: `profiles:${result.opened.length}`, ip: auditIp(req) });
    res.json(result);
  });

  // ── Settings shared between the person's profiles (the extension, on its token) ──

  app.get('/api/chrome-extension/agents-settings', (req, res) => {
    const state = getSharedSettings(extensionGrant(req)!.user.id);
    res.json(state ? { rev: state.rev, settings: state.settings } : { rev: 0, settings: null });
  });

  app.put('/api/chrome-extension/agents-settings', (req, res) => {
    const body = SharedBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res);
    const grant = extensionGrant(req)!;
    const state = putSharedSettings(grant.user.id, body.data.settings);
    dbApi.insertAuditLog({ userId: grant.user.id, action: 'chrome_extension.shared_settings', target: `extension:${grant.token.extension_id}`, ip: auditIp(req) });
    res.json({ rev: state.rev, settings: state.settings });
  });
}
