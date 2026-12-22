/**
 * Routes of the Chrome extension. Every route says who it admits:
 *  - the extension, on its own token (`tcx_…`, checked by the gate in
 *    `chrome-extension/auth.ts` before anything else): `pair` (the one-time code
 *    is the credential), `me`, `projects`, `agents`, `conversations`,
 *    `messages`, `stream`, `clips`;
 *  - a signed-in person (session or paired device), or the operator's CLI, for
 *    what mints, lists or revokes tokens: `authorize`, `codes`, `tokens`.
 * Nobody else: not a mission token, and the extension's token reaches no route
 * outside this prefix.
 */
import { randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { canonicalAgentName, listAgents, loadConfig, spawnAgent, teamVisibleAgents, BackendExhaustedError } from '../../agent.js';
import { extensionGrant, trackExtensionStream } from '../../chrome-extension/auth.js';
import { daemonReachableUrl } from '../../chrome-extension/daemon-url.js';
import { chromeOrigin } from '../../chrome-extension/origin.js';
import { pageContextsSchema } from '../../chrome-extension/page-context.js';
import { planTurn } from '../../chrome-extension/turn.js';
import {
  ExtensionCodeLimitError, EXTENSION_NAME_MAX, extensionIdOfOrigin, formatExtensionCode, getExtensionToken, grantExtensionToken,
  isValidExtensionId, issueExtensionCode, listExtensionTokens, redeemExtensionCode, remoteOriginOf, revokeExtensionToken, type ExtensionTokenRow,
} from '../../chrome-extension/store.js';
import { answerCard, controlSnapshot, pendingCards, touchesControl } from '../../chrome-extension/control.js';
import { addClip, ClipLimitError, deleteClip, listClips, CLIP_EXCERPT_MAX, CLIP_NOTE_MAX, CLIP_TITLE_MAX, CLIP_URL_MAX, type ClipRow } from '../../chrome-extension/clips.js';
import { endTokenConnection, lentTabRefusal } from '../../chrome-extension/autonomous.js';
import { siblingsOf } from '../../chrome-extension/group.js';
import { historyOf } from '../../chrome-extension/history.js';
import { latestTurnIsChrome } from '../../chrome-extension/turn-origin.js';
import {
  announce, complete, dispatch, endTokenLeases, holderOfTab, isTabAction, listLent, subscribe, TabLeaseError, COMMAND_TIMEOUT_MS,
} from '../../chrome-extension/tab-lease.js';
import { SPEECH_MAX_CHARS, SynthesisError, type Synthesizer } from '../../chrome-extension/voice.js';
import { AnnotationsSchema, formatAnnotations } from '../../chrome-extension/annotation-brief.js';
import { imageSchema } from '../../chrome-extension/image-attachment.js';
import { defaultBackendName } from '../../backends/index.js';
import { composePrompt, type PromptPresentation } from '../../prompt-presentation.js';
import { composeCaptureDescription, TaskCaptureBody } from '../../chrome-extension/task-capture.js';
import { listProjects, readMeta, autoColorFor } from '../../projects.js';
import { bus } from '../../bus.js';
import { sseHandler } from '../../sse.js';
import { dbApi } from '../../db.js';
import { isAppRelayRequest } from '../../http-peer.js';
import { auditIp } from '../../users/audit-actor.js';
import { rejectIfDenied, requestHasPermission, requireAuth, viewerFromRequest } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';
import { filterVisibleAgents } from '../../users/agent-access.js';
import { visibleProjectSlugs } from '../../users/project-access.js';
import { rejectIfAgentDenied } from '../../users/sharing-gate.js';
import { checkThrottle } from '../../users/login-throttle.js';
import { noteAuthFailure, sendThrottled, throttleKeys } from '../../users/throttle-http.js';
import { sendMissionTurn } from '../missions/routes.js';
import { createTaskFromBody } from '../kanban/routes.js';
import { parseTaskCreateBody } from '../kanban/task-create-body.js';
import { publishTodoChanged } from '../kanban/todo-api.js';
import { previewRoleAgent, roleForTaskType } from '../../agent-seed.js';
import { readRoles, type RoleSpec, type TaskRole } from '../../projects.js';
import { saveTaskAttachment, saveTodoAttachment, AttachmentError } from '../../attachments.js';

/** The agents the panel offers the person: those Timon shows them, project sharing included. */
function panelAgents(req: Request) {
  return filterVisibleAgents(viewerFromRequest(req), teamVisibleAgents(listAgents(), null));
}

/** Most characters of the person's own message. */
const MESSAGE_MAX = 20_000;
const CONVERSATIONS_MAX = 30;

const extensionName = z.string().trim().min(1).max(EXTENSION_NAME_MAX).regex(/^[^\p{Cc}]+$/u);
const PairBody = z.object({
  code: z.string().min(1).max(64),
  name: extensionName.optional(),
  /** The HTTPS origin of a Timon on another computer this Chrome pairs through (the extension's own address for it). */
  remote_origin: z.string().max(200).optional(),
}).strict();
const AuthorizeBody = z.object({ extension_id: z.string(), name: extensionName.optional() }).strict()
  .refine((b) => isValidExtensionId(b.extension_id), { message: 'extension_id is not a Chrome extension id', path: ['extension_id'] });
const AgentName = z.string().min(1).max(128);
const MessageBody = z.object({
  agent: AgentName,
  /** Absent: a new conversation. */
  mission_id: z.string().uuid().optional(),
  message: z.string().max(MESSAGE_MAX).refine((text) => text.trim() !== '', 'message is empty'),
  page_context: pageContextsSchema.optional(),
  /** The zone of the page the person drew (the lasso): one picture, PNG or JPEG. */
  image: imageSchema.optional(),
  /** The points marked on the page ("Annotate"): comments and elements, to be fixed. */
  annotations: AnnotationsSchema.optional(),
  /** The browser window of the panel the person typed in: the agent opens its tabs there. */
  window_id: z.number().int().min(0).optional(),
}).strict();
/** `agent` absent: the person's recent conversations across every agent they see. */
const ConversationsQuery = z.object({ agent: AgentName.optional(), limit: z.coerce.number().int().min(1).max(CONVERSATIONS_MAX).optional() });
const HISTORY_MAX = 100;
const SpeechBody = z.object({ text: z.string().max(SPEECH_MAX_CHARS).refine((text) => text.trim() !== '', 'text is empty') }).strict();
const StreamQuery = z.object({ mission: z.string().uuid() });
const TaskStatusQuery = z.object({ id: z.string().uuid() });

const TabsPresenceBody = z.object({
  mission_id: z.string().uuid(),
  tabs: z.array(z.object({
    tab_id: z.number().int().min(0),
    url: z.string().max(2048),
    title: z.string().max(300),
  }).strict()).max(10),
}).strict();
const TabsResultBody = z.object({
  command_id: z.string().uuid(),
  ok: z.boolean(),
  error: z.string().max(200).optional(),
  data: z.unknown().optional(),
}).strict();
const TabActBody = z.object({
  tab: z.string().min(1).max(64),
  action: z.string().min(1).max(32),
  args: z.record(z.string(), z.unknown()).optional(),
}).strict();
const AnswerValue = z.union([
  z.string().max(5_000),
  z.array(z.string().max(500)).max(8),
  z.object({ choice: z.string().max(500).optional(), choices: z.array(z.string().max(500)).max(8).optional(), text: z.string().max(5_000) }).strict(),
]);
const CardId = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/);
const AnswerBody = z.object({
  decision: z.enum(['allow', 'deny']),
  answers: z.record(z.string().max(1_000), AnswerValue).optional(),
}).strict();
/** Largest answer the extension may post back (a screenshot is the big one). */
const TAB_RESULT_MAX_BYTES = 8 * 1024 * 1024;

/** A page the person keeps: only web addresses (the clip is reopened from the panel), text trimmed. */
const ClipUrl = z.string().trim().max(CLIP_URL_MAX).refine((u) => {
  try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; }
}, 'url must be an http(s) address');
const ClipBody = z.object({
  title: z.string().trim().min(1).max(CLIP_TITLE_MAX),
  url: ClipUrl,
  excerpt: z.string().max(CLIP_EXCERPT_MAX).optional(),
  note: z.string().trim().max(CLIP_NOTE_MAX).optional(),
  project: z.string().min(1).max(128).optional(),
}).strict();
const ClipsQuery = z.object({
  q: z.string().max(200).optional(),
  project: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const ClipId = z.string().uuid();

const invalid = (res: Response, issues?: z.ZodIssue[]): void => {
  res.status(400).json({ ...apiError('invalid_request', 'invalid request'), ...(issues ? { issues: issues.map((i) => `${i.path.join('.')}: ${i.message}`) } : {}) });
};

/** The person behind a management request: a session, a paired device, or the operator's CLI. Never a mission or the extension. */
function managerOf(req: Request, res: Response): { id: string; isSuperadmin: boolean } | null {
  if (!requireAuth(req, res)) return null;
  const auth = req.auth!;
  if (auth.kind === 'api-token' || auth.kind === 'chrome-extension' || !auth.user) {
    res.status(403).json(apiError('extension_pairing_person_only', 'Authorising an extension is a person\'s gesture.'));
    return null;
  }
  return { id: auth.user.id, isSuperadmin: auth.isSuperadmin };
}

function clipView(row: ClipRow) {
  return { id: row.id, title: row.title, url: row.url, excerpt: row.excerpt, note: row.note, project: row.project, created_at: row.created_at };
}

function tokenView(row: ExtensionTokenRow) {
  return { id: row.id, name: row.name, extension_id: row.extension_id, created_at: row.created_at, last_seen_at: row.last_seen_at, remote_origin: row.remote_origin ?? null };
}

export type ChromeExtensionRouteOptions = {
  /** Reads a text aloud (the local piper service); null when this install has no speech service. */
  synthesize?: Synthesizer | null;
};

export function registerChromeExtensionRoutes(app: Router, options: ChromeExtensionRouteOptions = {}): void {
  const synthesize = options.synthesize ?? null;
  // ── Management: a person's gesture, normal authentication ────────────────

  app.post('/api/chrome-extension/authorize', (req, res) => {
    const who = managerOf(req, res);
    if (!who) return;
    const body = AuthorizeBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    const { row, token } = grantExtensionToken(who.id, body.data.extension_id, body.data.name ?? 'Chrome');
    dbApi.insertAuditLog({ userId: who.id, action: 'chrome_extension.authorize', target: `extension:${row.extension_id}`, ip: auditIp(req) });
    // The token is shown ONCE: the app hands it to the extension and forgets it. `base_url` is the daemon's
    // address, not the app's: the extension talks to the daemon.
    res.status(201).json({ ...tokenView(row), token, base_url: daemonReachableUrl() });
  });

  app.post('/api/chrome-extension/codes', (req, res) => {
    const who = managerOf(req, res);
    if (!who) return;
    try {
      const { code, expiresAt } = issueExtensionCode(who.id);
      res.status(201).json({ code: formatExtensionCode(code), expires_at: expiresAt, base_url: daemonReachableUrl() });
    } catch (err) {
      if (err instanceof ExtensionCodeLimitError) {
        res.status(429).json(apiError('extension_codes_limit', 'Too many pending codes: use one or wait for it to expire.'));
        return;
      }
      throw err;
    }
  });

  app.get('/api/chrome-extension/tokens', (req, res) => {
    const who = managerOf(req, res);
    if (!who) return;
    res.json({ tokens: listExtensionTokens(who.id, who.isSuperadmin).map((t) => ({ ...tokenView(t as ExtensionTokenRow), revoked_at: t.revoked_at })) });
  });

  app.delete('/api/chrome-extension/tokens/:id', (req, res) => {
    const who = managerOf(req, res);
    if (!who) return;
    const row = getExtensionToken(String(req.params.id));
    // Someone else's token is a 404, not a 403: it must not reveal that it exists.
    if (!row || (row.user_id !== who.id && !who.isSuperadmin)) {
      res.status(404).json(apiError('extension_token_not_found', 'extension token not found'));
      return;
    }
    const revoked = revokeExtensionToken(row.id);
    endTokenLeases(row.id);
    endTokenConnection(row.id);
    if (revoked) dbApi.insertAuditLog({ userId: who.id, action: 'chrome_extension.revoke', target: row.remote_origin ? `extension:${row.extension_id} via ${row.remote_origin}` : `extension:${row.extension_id}`, ip: auditIp(req) });
    res.json({ ok: true, revoked });
  });

  // ── Pairing: the one-time code is the credential ─────────────────────────

  app.post('/api/chrome-extension/pair', (req, res) => {
    const keys = throttleKeys(req, 'chrome-extension-pair', null);
    const verdict = checkThrottle(keys);
    if (!verdict.allowed) return sendThrottled(res, verdict);
    const body = PairBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res);
    // The gate already required an extension origin; the id comes from it, never from the body.
    const extensionId = extensionIdOfOrigin(req.headers.origin);
    if (!extensionId) return invalid(res);
    // A Chrome on another computer says so: plain HTTP from there would put the token on the wire in the clear, so it is refused.
    const remoteOrigin = body.data.remote_origin === undefined ? null : remoteOriginOf(body.data.remote_origin);
    if (body.data.remote_origin !== undefined && !remoteOrigin) {
      res.status(400).json(apiError('remote_requires_https', 'A Chrome on another computer pairs over HTTPS only.'));
      return;
    }
    // The app's relay marks what it forwards. The `remote_origin` is the extension's own word, so a Chrome behind the relay that
    // leaves it out must not pair as one of this computer: it would be handed the features tied to this machine's disk.
    if (isAppRelayRequest(req) && !remoteOrigin) {
      res.status(400).json(apiError('remote_origin_required', 'A Chrome that pairs through the app\'s address must say which HTTPS address it uses.'));
      return;
    }
    const granted = redeemExtensionCode(body.data.code, extensionId, body.data.name ?? 'Chrome', Date.now(), remoteOrigin);
    if (!granted) {
      noteAuthFailure(req, keys);
      // One answer for unknown, used and expired.
      res.status(401).json(apiError('invalid_code', 'invalid_code'));
      return;
    }
    dbApi.insertAuditLog({
      userId: granted.row.user_id, action: remoteOrigin ? 'chrome_extension.pair_remote' : 'chrome_extension.pair',
      target: remoteOrigin ? `extension:${extensionId} via ${remoteOrigin}` : `extension:${extensionId}`, ip: auditIp(req),
    });
    res.status(201).json({ ...tokenView(granted.row), token: granted.token });
  });

  // ── The extension, on its token ──────────────────────────────────────────

  app.get('/api/chrome-extension/me', (req, res) => {
    const grant = extensionGrant(req)!;
    // The person's own look (the scheme and the theme they chose in Timon), so the panel can wear it: two short
    // identifiers, nothing else of the preferences.
    const { scheme, theme } = dbApi.userPrefsGet(grant.user.id);
    res.json({ user: { id: grant.user.id, name: grant.user.name }, appearance: { scheme, theme }, extension_id: grant.token.extension_id, token_id: grant.token.id });
  });

  app.get('/api/chrome-extension/projects', (req, res) => {
    const workspaces = new Map(dbApi.listWorkspaceRows().map((w) => [w.slug.toLowerCase(), w]));
    // Project sharing: the panel lists the projects the person reaches in Timon.
    const visible = visibleProjectSlugs(viewerFromRequest(req));
    const projects = listProjects().filter((slug) => visible === null || visible.has(slug)).map((slug) => {
      const meta = readMeta(slug);
      const pole = meta.workspace ? workspaces.get(meta.workspace.toLowerCase()) : undefined;
      // The pole a project points to by its slug (compared case-insensitively); a tag without a row still groups, by its name.
      const workspace = pole
        ? { slug: pole.slug, name: pole.name || pole.slug, color: pole.color ?? autoColorFor(pole.name || pole.slug) }
        : meta.workspace ? { slug: meta.workspace, name: meta.workspace, color: autoColorFor(meta.workspace) } : null;
      return { slug, name: meta.name || slug, color: meta.color || autoColorFor(meta.name || slug), workspace };
    });
    res.json({ projects });
  });

  app.get('/api/chrome-extension/agents', (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project : null;
    const agents = panelAgents(req)
      .filter((a) => !a.ephemeral && (project === null || a.project === project))
      // Identity only: no working directory, tools or directives leave the daemon for a browser add-on.
      // `look` (skull, fur, eyes, accessory) and `avatar` (which head the agent shows) let the panel draw the same mascot as the app.
      .map((a) => ({ name: a.name, project: a.project ?? null, role: a.role ?? null, emoji: a.emoji ?? null, color: a.color ?? null, icon_url: a.icon_url ?? null, look: a.look ?? null, avatar: a.avatar ?? null }));
    res.json({ agents });
  });

  app.get('/api/chrome-extension/conversations', (req, res) => {
    const query = ConversationsQuery.safeParse(req.query);
    if (!query.success) return invalid(res, query.error.issues);
    let agents: string[];
    if (query.data.agent) {
      const agent = canonicalAgentName(query.data.agent);
      if (!panelAgents(req).some((a) => a.name === agent)) {
        res.status(404).json(apiError('agent_not_found', 'agent not found'));
        return;
      }
      agents = [agent];
    } else {
      // Same visibility as the agents list: no hidden agent's conversation leaks through the recent ones.
      agents = panelAgents(req).filter((a) => !a.ephemeral).map((a) => a.name);
    }
    // `user`: the conversations a person started, not the ones a routine or another agent did.
    const rows = scopedDb(viewerFromRequest(req)).listMissions(query.data.limit ?? 15, agents, undefined, 'user');
    res.json({
      conversations: rows.map((m) => ({
        id: m.id, agent: m.agent_name, title: m.title ?? null, preview: m.mission.slice(0, 200),
        status: m.status, started_at: m.started_at, ended_at: m.ended_at,
      })),
    });
  });

  // What a conversation already says, so an existing thread does not open empty.
  app.get('/api/chrome-extension/history', (req, res) => {
    const query = StreamQuery.safeParse(req.query);
    if (!query.success) return invalid(res, query.error.issues);
    // The scoped read hides another account's conversation: a 404, never a 403.
    const mission = scopedDb(viewerFromRequest(req)).getMission(query.data.mission);
    if (!mission) {
      res.status(404).json(apiError('mission_not_found', 'mission not found'));
      return;
    }
    res.json({ mission_id: mission.id, agent: mission.agent_name, messages: historyOf(dbApi.listChatEvents(mission.id), HISTORY_MAX) });
  });

  app.post('/api/chrome-extension/messages', async (req, res) => {
    const body = MessageBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    const { message, page_context: page } = body.data;
    const agent = canonicalAgentName(body.data.agent);
    if (!panelAgents(req).some((a) => a.name === agent)) {
      res.status(404).json(apiError('agent_not_found', 'agent not found'));
      return;
    }
    // A reader of the agent's project sees it, a turn needs `launch` there.
    if (rejectIfAgentDenied(req, res, agent, 'launch')) return;
    const plan = planTurn(message, page, body.data.image, body.data.annotations ? formatAnnotations(body.data.annotations) : null);
    if (!plan.ok) {
      res.status(plan.status).json(plan.body);
      return;
    }
    const { turnFor } = plan;
    const backendOf = (name: string, override?: string | null): string => {
      try { return override ?? loadConfig(name).backend ?? defaultBackendName(); } catch { return override ?? defaultBackendName(); }
    };
    const attached = plan.attached;

    if (body.data.mission_id) {
      const mission = scopedDb(viewerFromRequest(req)).getMission(body.data.mission_id);
      if (!mission) {
        res.status(404).json(apiError('mission_not_found', 'mission not found'));
        return;
      }
      if (mission.agent_name !== agent) {
        res.status(400).json(apiError('mission_agent_mismatch', 'This conversation belongs to another agent.'));
        return;
      }
      const turn = turnFor(mission.id, backendOf(agent, mission.backend_override));
      const outcome = await sendMissionTurn(mission, { input: turn.input, images: turn.images }, chromeOrigin(body.data.window_id), turn.shown, viewerFromRequest(req));
      if (outcome.status >= 300) {
        res.status(outcome.status).json(outcome.body);
        return;
      }
      dbApi.markMissionUserEngaged(mission.id);
      res.status(200).json({ mission_id: mission.id, spawned: false, page_attached: attached, pages_attached: plan.pagesAttached, page_truncated: plan.truncated });
      return;
    }

    if (!requestHasPermission(req, 'missions:spawn')) {
      res.status(403).json(apiError('spawn_not_allowed', 'Starting a conversation is not allowed for this account.'));
      return;
    }
    const missionId = randomUUID();
    const first = turnFor(missionId, backendOf(agent));
    try {
      await spawnAgent(agent, first.input, undefined, {
        missionId, ownerUserId: extensionGrant(req)!.user.id, origin: chromeOrigin(body.data.window_id), presentation: first.shown.presentation, images: first.images,
        missionLabel: message.trim().slice(0, 200), explicitResume: null,
      });
    } catch (err) {
      if (err instanceof BackendExhaustedError) {
        res.status(429).json({ error: (err as Error).message, code: 'backend_exhausted', backend: err.backend });
        return;
      }
      res.status(500).json(apiError('conversation_start_failed', (err as Error).message, { detail: (err as Error).message }));
      return;
    }
    res.status(201).json({ mission_id: missionId, spawned: true, page_attached: attached, pages_attached: plan.pagesAttached, page_truncated: plan.truncated });
  });

  // The mechanism the app already uses (`sse.ts`), narrowed to ONE conversation: the global stream
  // carries every mission, which a side panel never needs.
  app.get('/api/chrome-extension/stream', (req, res) => {
    const query = StreamQuery.safeParse(req.query);
    if (!query.success) return invalid(res, query.error.issues);
    req.params = { id: query.data.mission };
    sseHandler(req, res);
    if (res.writableEnded || res.destroyed) return;
    // Commands for the tabs this extension lent to THIS conversation ride the same stream. Each frame is
    // written whole, so it never interleaves with the handler's own two-part frames.
    const grant = extensionGrant(req)!;
    const unsubscribe = subscribe(grant.token.id, query.data.mission, (command) => {
      if (!res.writableEnded && !res.destroyed) res.write(`event: client-browser-command\ndata: ${JSON.stringify(command)}\n\n`);
    });
    res.on('close', unsubscribe);
  });

  // ── Voice: reading an answer aloud ───────────────────────────────────────

  // Lets the panel show the listen buttons only when this install can speak.
  app.get('/api/chrome-extension/voice', (_req, res) => {
    res.json({ tts: synthesize !== null });
  });

  app.post('/api/chrome-extension/tts', async (req, res) => {
    const body = SpeechBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    if (!synthesize) {
      res.status(503).json(apiError('tts_unavailable', 'This installation has no speech service.'));
      return;
    }
    try {
      const wav = await synthesize(body.data.text.trim());
      res.status(200).type('audio/wav').set('cache-control', 'private, max-age=3600').send(wav);
    } catch (err) {
      if (err instanceof SynthesisError) {
        // Literal codes: the app's check that every code has a message reads them from the source.
        if (err.code === 'unavailable') res.status(503).json(apiError('tts_unavailable', 'The speech service did not answer.'));
        else res.status(502).json(apiError('tts_failed', 'The speech service did not answer.'));
        return;
      }
      throw err;
    }
  });

  // ── Clips: what the person keeps from the web ────────────────────────────
  // The extension's token only; every read and delete is scoped to the account behind it.

  app.post('/api/chrome-extension/clips', (req, res) => {
    const body = ClipBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    if (body.data.project !== undefined && !listProjects().includes(body.data.project)) {
      res.status(404).json(apiError('project_not_found', 'project not found'));
      return;
    }
    try {
      const row = addClip(extensionGrant(req)!.user.id, body.data);
      res.status(201).json({ clip: clipView(row) });
    } catch (err) {
      if (err instanceof ClipLimitError) {
        res.status(429).json(apiError('clips_limit', 'Too many kept pages: delete some first.'));
        return;
      }
      throw err;
    }
  });

  // ── Control room: what runs, what waits, answered from the browser ──────
  // Every read and answer is narrowed to the person behind the token (their missions, their cards), even
  // when that person is an administrator who could read more in the app.

  app.get('/api/chrome-extension/control', (req, res) => {
    const grant = extensionGrant(req)!;
    res.json(controlSnapshot(grant.user, viewerFromRequest(req)));
  });

  app.get('/api/chrome-extension/pending', (req, res) => {
    res.json({ cards: pendingCards(extensionGrant(req)!.user) });
  });

  app.post('/api/chrome-extension/pending/:id/answer', (req, res) => {
    const id = CardId.safeParse(req.params.id);
    const body = AnswerBody.safeParse(req.body ?? {});
    if (!id.success || !body.success) return invalid(res, body.success ? undefined : body.error.issues);
    const grant = extensionGrant(req)!;
    const outcome = answerCard(grant.user, id.data, body.data.decision === 'deny' ? { decision: 'deny' } : { decision: 'allow', answers: body.data.answers });
    if (!outcome.ok) {
      const body = outcome.code === 'card_gone' ? apiError('card_gone', outcome.message)
        : outcome.code === 'card_app_only' ? apiError('card_app_only', outcome.message)
        : outcome.code === 'answers_invalid' ? apiError('answers_invalid', outcome.message)
        : apiError('choice_not_offered', outcome.message);
      res.status(outcome.status).json(body);
      return;
    }
    dbApi.insertAuditLog({ userId: grant.user.id, action: `chrome_extension.answer_${body.data.decision}`, target: `card:${id.data}`, ip: auditIp(req) });
    res.json({ ok: true });
  });

  // A hint stream for the offscreen document: "something that concerns this person changed, read again".
  // It carries no content, so nothing can leak through it; the reads above do the filtering.
  app.get('/api/chrome-extension/control/stream', (req, res) => {
    const user = extensionGrant(req)!.user;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
    res.write('event: ready\ndata: {}\n\n');
    let timer: ReturnType<typeof setTimeout> | null = null;
    const changed = (ev: Parameters<typeof touchesControl>[1]) => {
      if (timer || !touchesControl(user, ev)) return;
      // A burst of events is one refetch.
      timer = setTimeout(() => { timer = null; if (!res.writableEnded) res.write('event: changed\ndata: {}\n\n'); }, 250);
    };
    bus.on('event', changed);
    const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15_000);
    const untrackAccess = trackExtensionStream(req, res);
    res.on('close', () => { bus.off('event', changed); clearInterval(ping); if (timer) clearTimeout(timer); untrackAccess(); });
  });

  // ── Tasks: a task or an idea from the page the person is on ────────────
  // The person's own right to write the Kanban (`kanban:write`) decides, never the token's: the extension
  // adds no authority. The task is made by the same function as `POST /api/tasks`, so every guard there holds.

  app.post('/api/chrome-extension/tasks', (req, res) => {
    // The gate admitted a live extension token; the person behind it needs the right to write the board.
    if (rejectIfDenied(req, res, 'kanban:write')) return;
    const body = TaskCaptureBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    const input = body.data;
    if (!dbApi.getProjectRow(input.project)) {
      res.status(404).json(apiError('project_not_found', 'project not found'));
      return;
    }
    const viewer = viewerFromRequest(req);
    const description = composeCaptureDescription(input);
    let created: { kind: 'task' | 'idea'; id: string; status: string };
    let attach: (data: string) => void;
    if (input.idea_only) {
      // The notebook, not the board: an idea is never picked up by the dispatcher.
      const item = scopedDb(viewer).insertProjectTodo({ text: input.title, project: input.project, notes: description || null, author: 'user' });
      publishTodoChanged(item);
      created = { kind: 'idea', id: String(item.id), status: 'idea' };
      attach = (data) => { saveTodoAttachment(item.id, { name: 'page.png', data, mime: 'image/png' }); };
    } else {
      let spec: RoleSpec | undefined;
      try { spec = readRoles(input.project.toLowerCase())[input.type as TaskRole]; } catch { /* no roles.json */ }
      const agent = previewRoleAgent(input.project, roleForTaskType(input.type), spec)?.agent;
      if (!agent) {
        res.status(409).json(apiError('no_agent_for_project', 'No agent can take this kind of task in this project.'));
        return;
      }
      const parsed = parseTaskCreateBody({ title: input.title, description: description || undefined, agent_name: agent, type: input.type, project: input.project });
      if (!parsed.ok) return invalid(res);
      const made = createTaskFromBody(req, parsed.value);
      if (made.status >= 300) {
        res.status(made.status).json(made.json);
        return;
      }
      const task = made.json.task as { id: string; status: string };
      created = { kind: 'task', id: task.id, status: task.status };
      attach = (data) => { saveTaskAttachment(task.id, { name: 'page.png', data, mime: 'image/png' }); };
    }
    // The capture is a bonus: a task that was made stays made when the picture is refused.
    let screenshot = false;
    if (input.screenshot) {
      try { attach(input.screenshot); screenshot = true; } catch (err) { if (!(err instanceof AttachmentError)) throw err; }
    }
    dbApi.insertAuditLog({ userId: extensionGrant(req)!.user.id, action: 'chrome_extension.task', target: `${created.kind}:${created.id}`, ip: auditIp(req) });
    // The board has no deep link to one task yet: the panel opens it.
    res.status(201).json({ ...created, title: input.title, project: input.project, type: input.idea_only ? null : input.type, screenshot, app_path: '/kanban' });
  });

  // The status of a task this person made, for the panel's follow-up. The scoped read hides another account's task.
  app.get('/api/chrome-extension/tasks', (req, res) => {
    const query = TaskStatusQuery.safeParse(req.query);
    if (!query.success) return invalid(res, query.error.issues);
    const task = scopedDb(viewerFromRequest(req)).getTask(query.data.id);
    if (!task) {
      res.status(404).json(apiError('task_not_found', 'task not found'));
      return;
    }
    res.json({ id: task.id, title: task.title, status: task.status, project: task.project ?? null, agent: task.agent_name });
  });

  app.get('/api/chrome-extension/clips', (req, res) => {
    const query = ClipsQuery.safeParse(req.query);
    if (!query.success) return invalid(res, query.error.issues);
    const rows = listClips(extensionGrant(req)!.user.id, { query: query.data.q, project: query.data.project, limit: query.data.limit });
    res.json({ clips: rows.map(clipView) });
  });

  app.delete('/api/chrome-extension/clips/:id', (req, res) => {
    const id = ClipId.safeParse(req.params.id);
    if (!id.success) return invalid(res, id.error.issues);
    // Someone else's clip is a 404, like an unknown one.
    if (!deleteClip(extensionGrant(req)!.user.id, id.data)) {
      res.status(404).json(apiError('clip_not_found', 'clip not found'));
      return;
    }
    res.json({ ok: true });
  });

  // ── Lent tabs: presence and results, from the extension ─────────────────
  // What the person lends is announced by the extension (on its token); the agent's side is `/api/chrome-tabs`.

  app.post('/api/chrome-extension/tabs/presence', (req, res) => {
    const body = TabsPresenceBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    // The scoped read hides another account's conversation.
    const mission = scopedDb(viewerFromRequest(req)).getMission(body.data.mission_id);
    if (!mission) {
      res.status(404).json(apiError('mission_not_found', 'mission not found'));
      return;
    }
    // A tab goes to ONE agent of a group at a time: another member still holding it keeps it until it lets go.
    const tokenId = extensionGrant(req)!.token.id;
    const siblings = siblingsOf(mission.id);
    for (const t of body.data.tabs) {
      const holder = siblings.length ? holderOfTab(tokenId, siblings, t.tab_id) : null;
      if (holder) {
        res.status(409).json(apiError('tab_locked', `This tab is held by ${holder.agent}.`, { holder: holder.agent }));
        return;
      }
    }
    announce(
      tokenId, mission.id, mission.agent_name,
      body.data.tabs.map((t) => ({ tabId: t.tab_id, url: t.url, title: t.title })),
    );
    res.json({ ok: true, lent: body.data.tabs.length });
  });

  app.post('/api/chrome-extension/tabs/result', (req, res) => {
    const body = TabsResultBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    if (JSON.stringify(body.data.data ?? null).length > TAB_RESULT_MAX_BYTES) {
      res.status(413).json(apiError('result_too_large', 'result too large'));
      return;
    }
    const accepted = complete(extensionGrant(req)!.token.id, body.data.command_id, {
      ok: body.data.ok, ...(body.data.error ? { error: body.data.error } : {}), ...(body.data.data !== undefined ? { data: body.data.data } : {}),
    });
    // Unknown, expired or someone else's command: one answer.
    if (!accepted) {
      res.status(404).json(apiError('command_not_found', 'command not found'));
      return;
    }
    res.json({ ok: true });
  });

  // ── Lent tabs: the agent's side, on its mission token ───────────────────

  /** The conversation behind a mission token, only while its current turn comes from the Chrome side panel. */
  function agentMission(req: Request, res: Response): string | null {
    const auth = req.auth;
    if (!requireAuth(req, res)) return null;
    if (auth?.kind !== 'api-token' || !auth.missionId) {
      res.status(403).json(apiError('chrome_tabs_agent_only', 'Lent tabs are reached by the agent of the conversation.'));
      return null;
    }
    // Only a turn typed in the side panel reaches a lent tab; the app, a routine or another agent does not see them.
    if (!latestTurnIsChrome(dbApi.listChatEvents(auth.missionId))) {
      res.status(403).json(apiError('chrome_turn_required', lentTabRefusal()));
      return null;
    }
    return auth.missionId;
  }

  app.get('/api/chrome-tabs', (req, res) => {
    const missionId = agentMission(req, res);
    if (!missionId) return;
    res.json({ tabs: listLent(missionId) });
  });

  app.post('/api/chrome-tabs/act', async (req, res) => {
    const missionId = agentMission(req, res);
    if (!missionId) return;
    const body = TabActBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    if (!isTabAction(body.data.action)) {
      res.status(400).json(apiError('action_not_allowed', 'This action is not allowed on a lent tab.'));
      return;
    }
    try {
      const result = await dispatch(missionId, body.data.tab, body.data.action, body.data.args ?? {}, { timeoutMs: COMMAND_TIMEOUT_MS });
      res.json(result);
    } catch (err) {
      if (err instanceof TabLeaseError) {
        // Literal codes, one per case: the interface's message check reads them as text.
        switch (err.code) {
          case 'timeout':
            res.status(504).json(apiError('timeout', err.message));
            return;
          case 'tab_unreachable':
            res.status(502).json(apiError('tab_unreachable', err.message));
            return;
          case 'revoked':
            res.status(409).json(apiError('revoked', err.message));
            return;
          default:
            res.status(409).json(apiError('tab_not_lent', err.message));
            return;
        }
      }
      throw err;
    }
  });
}
