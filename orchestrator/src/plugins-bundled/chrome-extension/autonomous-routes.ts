/**
 * Routes of the autonomous agents in Chrome. Two doors, never mixed:
 *  - the EXTENSION, on its own token (`chrome-extension/auth.ts` gates the paths before anything else):
 *    `autonomous/stream` (commands), `autonomous/presence`, `autonomous/result`;
 *  - the AGENT, on its mission token: `POST /api/chrome-agent/call`, whatever started the mission
 *    (a message typed in the panel, a routine, a Kanban task, another agent).
 * Nobody else: not the daemon-token, a session, or an anonymous request.
 * What the agent may do is decided in Chrome (the setting is OFF by default), then here: a command is
 * refused, never queued, while the mode is off, Timon is paused or no stream is open.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { dbApi } from '../../db.js';
import { latestTurnWindow } from '../../chrome-extension/turn-origin.js';
import { extensionGrant, trackExtensionStream } from '../../chrome-extension/auth.js';
import {
  AUTONOMOUS_TIMEOUT_MS, AutonomousError, announceConnection, completeCommand, dispatchAgentCommand,
  listProfilesText, subscribeConnection, switchProfile, AUTONOMOUS_TOOLS, type ExtensionTool,
} from '../../chrome-extension/autonomous.js';
import { UPLOAD_MAX_FILES, UploadPathError, validateUploadPaths } from '../../chrome-extension/upload-paths.js';
import { requireAuth, viewerFromRequest } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';

/** Largest answer the extension may post back (a screenshot is the big one). */
const RESULT_MAX_BYTES = 8 * 1024 * 1024;
const AGENT_NAME = /^[\w.-]{1,64}$/;

const text = (max: number) => z.string().max(max);
const tabId = z.number().int().min(0).optional();

/** One schema per tool: what the model sends is network input. Unknown fields are dropped. */
const ARGS: Record<(typeof AUTONOMOUS_TOOLS)[number], z.ZodType<Record<string, unknown>>> = {
  list_profiles: z.object({}),
  switch_profile: z.object({ profile: text(200).min(1), browser: text(64).optional() }),
  tabs_context: z.object({}),
  tabs_create: z.object({ url: text(2048).optional() }),
  tabs_close: z.object({ tabId: z.number().int().min(0) }),
  navigate: z.object({ tabId, url: text(2048).min(1) }),
  get_page_text: z.object({ tabId, max_chars: z.number().int().min(1).max(100_000).optional(), max_items: z.number().int().min(1).max(500).optional() }),
  read_page: z.object({ tabId, filter: z.enum(['interactive', 'all']).optional(), max_chars: z.number().int().min(1).max(100_000).optional() }),
  find: z.object({ tabId, query: text(500).min(1) }),
  computer: z.object({
    tabId,
    action: z.enum(['screenshot', 'left_click', 'right_click', 'double_click', 'triple_click', 'hover', 'type', 'key', 'scroll', 'scroll_to', 'left_click_drag', 'wait']),
    coordinate: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    ref: text(64).optional(),
    start_coordinate: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    start_ref: text(64).optional(),
    text: text(20_000).optional(),
    scroll_direction: z.enum(['up', 'down', 'left', 'right']).optional(),
    scroll_amount: z.number().int().min(1).max(50).optional(),
    duration: z.number().min(0).max(10).optional(),
  }),
  form_input: z.object({ tabId, ref: text(64).min(1), value: z.union([z.string().max(20_000), z.number(), z.boolean()]) }),
  upload_file: z.object({
    tabId,
    ref: text(64).min(1).optional(),
    // Where to attach when the target has no ref (a drop zone made of a plain div): a CSS selector, or a point of the latest screenshot.
    selector: text(1000).min(1).optional(),
    coordinate: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    paths: z.array(text(4096).min(1)).min(1).max(UPLOAD_MAX_FILES),
    method: z.enum(['auto', 'drop']).optional(),
  }).refine((v) => [v.ref, v.selector, v.coordinate].filter((t) => t !== undefined).length <= 1, { message: 'Give only one of ref, selector and coordinate.' }),
  handle_dialog: z.object({ tabId, action: z.enum(['accept', 'dismiss']), prompt_text: text(20_000).optional() }),
  wait_for: z.object({
    tabId,
    text: text(2000).min(1).optional(),
    selector: text(1000).min(1).optional(),
    ref: text(64).min(1).optional(),
    state: z.enum(['visible', 'hidden']).optional(),
    timeout_s: z.number().finite().min(0).max(60).optional(),
  }).refine((v) => v.text !== undefined || v.selector !== undefined || v.ref !== undefined, { message: 'Give text, selector or ref.' }),
  // Without url or ref it lists the agent's downloads; with one of them it downloads and waits.
  downloads: z.object({
    tabId,
    // Absolute or relative to the page, but never another scheme: a blob: or data: address only exists inside the page that made it,
    // and file:, ftp: and the like are not the web. The extension checks again, and the site (redirects too) against the person's rules.
    url: text(4096).min(1).refine((u) => !/^(?!https?:)[a-z][a-z0-9+.-]*:/i.test(u.trim()), { message: 'Only http(s) addresses can be downloaded (not blob:, data:, file:…).' }).optional(),
    ref: text(64).min(1).optional(),
    timeout_s: z.number().finite().min(0).max(90).optional(),
  }).refine((v) => v.url === undefined || v.ref === undefined, { message: 'Give url or ref, not both.' }),
  console_messages: z.object({ tabId, level: z.enum(['error', 'warning', 'all']).optional(), clear: z.boolean().optional() }),
  // With `id` (the one the list gave, "r12"): one request in detail, and `body` asks for the response body, which the extension refuses
  // unless the person switched JavaScript on. Without `id`: the list.
  network_requests: z.object({
    tabId,
    id: text(16).regex(/^r\d{1,9}$/).optional(),
    body: z.boolean().optional(),
    filter: text(500).min(1).optional(),
    type: text(32).regex(/^[A-Za-z][A-Za-z-]*$/).optional(),
    failed_only: z.boolean().optional(),
  }),
  javascript_exec: z.object({ tabId, code: text(20_000).min(1) }),
};

const CallBody = z.object({ tool: z.string().min(1).max(32), args: z.record(z.string(), z.unknown()).optional() }).strict();

const PresenceBody = z.object({
  // The extension's random key, found again on disk to learn which browser profile this is (never a secret).
  profile_key: z.string().regex(/^[\w-]{16,100}$/).nullable().optional(),
  label: z.string().trim().min(1).max(100),
  account: z.string().trim().max(200).nullable().optional(),
  enabled: z.boolean(),
  paused: z.boolean(),
  javascript: z.boolean(),
  agents: z.array(z.object({
    agent: z.string().regex(AGENT_NAME),
    window_id: z.number().int().nullable().optional(),
    site: z.string().max(253).nullable().optional(),
    tabs: z.number().int().min(0).max(100),
    since: z.number().int().min(0),
  }).strict()).max(50),
}).strict();

const ResultBody = z.object({
  command_id: z.string().uuid(),
  ok: z.boolean(),
  error: z.string().max(500).optional(),
  data: z.unknown().optional(),
}).strict();

/** One validation issue as a sentence the model can act on: which field, and what is expected. */
export function describeIssue(i: z.ZodIssue): string {
  const field = i.path.join('.') || 'arguments';
  if (i.code === 'too_big') return `${field} must be at most ${String(i.maximum)}${field === 'scroll_amount' ? ' (scroll ticks, not pixels)' : ''}`;
  if (i.code === 'too_small') return `${field} must be at least ${String(i.minimum)}`;
  if (i.code === 'invalid_value') return `${field} must be one of: ${i.values.map(String).join(', ')}`;
  if (i.code === 'invalid_type') {
    const received = /received (\w+)/.exec(i.message)?.[1];
    return received === 'undefined' ? `${field} is required` : `${field} must be a ${i.expected}${received ? ` (got ${received})` : ''}`;
  }
  return `${field}: ${i.message}`;
}

const invalid = (res: Response, issues?: z.ZodIssue[], tool?: string): void => {
  const detail = issues?.length ? `: ${issues.map(describeIssue).join('; ')}` : '';
  res.status(400).json({ ...apiError('invalid_request', `Invalid arguments${tool ? ` for ${tool}` : ''}${detail}`), ...(issues ? { issues: issues.map((i) => `${i.path.join('.')}: ${i.message}`) } : {}) });
};

/** The agent and the person behind a mission token; anything else is refused. */
function agentOf(req: Request, res: Response): { agent: string; userId: string; missionId: string } | null {
  if (!requireAuth(req, res)) return null;
  const auth = req.auth;
  if (auth?.kind !== 'api-token' || !auth.missionId) {
    res.status(403).json(apiError('chrome_agent_only', 'The Chrome tools are reached by the agent of a conversation.'));
    return null;
  }
  const mission = scopedDb(viewerFromRequest(req)).getMission(auth.missionId);
  if (!mission || !AGENT_NAME.test(mission.agent_name)) {
    res.status(404).json(apiError('mission_not_found', 'mission not found'));
    return null;
  }
  // A mission with no person behind it has no Chrome to work in.
  if (!auth.user) {
    res.status(403).json(apiError('chrome_agent_no_owner', 'This conversation has no account whose Chrome it could use.'));
    return null;
  }
  return { agent: mission.agent_name, userId: auth.user.id, missionId: auth.missionId };
}

const asText = (value: string) => ({ content: [{ type: 'text', text: value }] });

export function registerAutonomousRoutes(app: Router): void {
  // ── The extension's side ─────────────────────────────────────────────────

  app.get('/api/chrome-extension/autonomous/stream', (req, res) => {
    const grant = extensionGrant(req)!;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
    res.write('event: ready\ndata: {}\n\n');
    // Each frame is written whole, so it never interleaves with the keep-alive comment.
    const unsubscribe = subscribeConnection(grant.token.id, (command) => {
      if (!res.writableEnded && !res.destroyed) res.write(`event: autonomous-command\ndata: ${JSON.stringify(command)}\n\n`);
    });
    const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15_000);
    // The Chrome an account lends stops taking orders once that account's access ends.
    const untrackAccess = trackExtensionStream(req, res);
    res.on('close', () => { unsubscribe(); clearInterval(ping); untrackAccess(); });
  });

  app.post('/api/chrome-extension/autonomous/presence', (req, res) => {
    const body = PresenceBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    const grant = extensionGrant(req)!;
    announceConnection(grant.token.id, grant.user.id, {
      profileKey: body.data.profile_key ?? null,
      label: body.data.label, account: body.data.account ?? null, enabled: body.data.enabled, paused: body.data.paused, javascript: body.data.javascript,
      agents: body.data.agents.map((a) => ({ agent: a.agent, windowId: a.window_id ?? null, site: a.site ?? null, tabs: a.tabs, since: a.since })),
    });
    res.json({ ok: true });
  });

  app.post('/api/chrome-extension/autonomous/result', (req, res) => {
    const body = ResultBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    if (JSON.stringify(body.data.data ?? null).length > RESULT_MAX_BYTES) {
      res.status(413).json(apiError('result_too_large', 'result too large'));
      return;
    }
    const accepted = completeCommand(extensionGrant(req)!.token.id, body.data.command_id, {
      ok: body.data.ok, ...(body.data.error ? { error: body.data.error } : {}), ...(body.data.data !== undefined ? { data: body.data.data } : {}),
    });
    // Unknown, expired or someone else's command: one answer.
    if (!accepted) {
      res.status(404).json(apiError('command_not_found', 'command not found'));
      return;
    }
    res.json({ ok: true });
  });

  // ── The agent's side ─────────────────────────────────────────────────────

  app.post('/api/chrome-agent/call', async (req, res) => {
    const who = agentOf(req, res);
    if (!who) return;
    const body = CallBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    const tool = body.data.tool as (typeof AUTONOMOUS_TOOLS)[number];
    if (!(AUTONOMOUS_TOOLS as readonly string[]).includes(tool)) {
      res.status(400).json(apiError('chrome_tool_unknown', `Unknown tool: ${body.data.tool}`));
      return;
    }
    const args = ARGS[tool].safeParse(body.data.args ?? {});
    if (!args.success) return invalid(res, args.error.issues, tool);
    try {
      if (tool === 'list_profiles') {
        res.json(asText(listProfilesText(who.userId, who.agent)));
        return;
      }
      if (tool === 'switch_profile') {
        res.json(asText(await switchProfile(who.userId, who.agent, String(args.data.profile), { browser: typeof args.data.browser === 'string' ? args.data.browser : undefined })));
        return;
      }
      let sent = args.data;
      if (tool === 'upload_file') {
        // The daemon owns this disk: only real paths of ordinary, allowed files reach Chrome, with their sizes for the report.
        try {
          const files = await validateUploadPaths(args.data.paths as string[]);
          sent = { ...args.data, paths: files.paths, sizes: files.sizes };
        } catch (err) {
          if (err instanceof UploadPathError) {
            res.status(422).json(apiError('chrome_upload_refused', err.message));
            return;
          }
          throw err;
        }
      }
      const result = await dispatchAgentCommand(who.userId, who.agent, tool as ExtensionTool, sent, { timeoutMs: AUTONOMOUS_TIMEOUT_MS, panelWindowId: latestTurnWindow(dbApi.listChatEvents(who.missionId)) });
      if (!result.ok) {
        // The extension's own reason (a blocked site, a refused answer, a stale ref): shown to the agent as is.
        res.status(422).json(apiError('chrome_action_failed', result.error ?? 'The action failed.'));
        return;
      }
      const content = (result.data as { content?: unknown } | undefined)?.content;
      res.json({ content: Array.isArray(content) ? content : [] });
    } catch (err) {
      if (err instanceof AutonomousError) {
        refuse(res, err);
        return;
      }
      throw err;
    }
  });
}

/** One literal code per case: the interface's message check reads them as text. */
function refuse(res: Response, err: AutonomousError): void {
  switch (err.code) {
    case 'not_connected': res.status(502).json(apiError('chrome_not_connected', err.message)); return;
    case 'profile_not_connected': res.status(502).json(apiError('profile_not_connected', err.message)); return;
    case 'profile_open_failed': res.status(502).json(apiError('profile_open_failed', err.message)); return;
    case 'profile_open_timeout': res.status(504).json(apiError('profile_open_timeout', err.message)); return;
    case 'profile_not_paired': res.status(409).json(apiError('profile_not_paired', err.message)); return;
    case 'disconnected': res.status(502).json(apiError('chrome_disconnected', err.message)); return;
    case 'timeout': res.status(504).json(apiError('chrome_timeout', err.message)); return;
    case 'autonomous_off': res.status(409).json(apiError('autonomous_off', err.message)); return;
    case 'paused': res.status(409).json(apiError('paused', err.message)); return;
    case 'upload_remote': res.status(409).json(apiError('upload_remote', err.message)); return;
    case 'javascript_off': res.status(409).json(apiError('javascript_off', err.message)); return;
    case 'ambiguous_profile': res.status(409).json(apiError('ambiguous_profile', err.message)); return;
    case 'unknown_profile': res.status(404).json(apiError('unknown_profile', err.message)); return;
  }
}
