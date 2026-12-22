/**
 * `/api/gpt-live/codex/*` — the voice session opened through the Codex CLI, on
 * the caller's ChatGPT subscription instead of an API key.
 *
 * Every route wants a signed-in person (session cookie or paired device)
 * holding `missions:spawn`: a call spends that person's subscription and only
 * a screen with a microphone has a use for it. A call answers to its owner
 * alone, a superadmin included.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../../api-error.js';
import { dbApi } from '../../../db.js';
import { settingBool, settingStr } from '../../../settings.js';
import { forbidden, isPersonAuth, rejectIfDenied, requireAuth, viewerFromRequest } from '../../../users/identity.js';
import { scopedDb } from '../../../users/scoped-db.js';
import { GPT_LIVE_SETTING, GPT_LIVE_SOURCE_SETTING, SessionBody, voicePrompt } from '../routes.js';
import { turnAnswer } from './answer.js';
import { MIN_CODEX_VERSION, type CodexVoice } from './calls.js';
import { callNotFound, failed, VoiceError } from './errors.js';

const CallId = z.string().uuid();
const EventsQuery = z.object({ after: z.coerce.number().int().min(0).max(1_000_000).default(0) });
const DelegationId = z.string().min(1).max(200);
const SpeechBody = z.object({
  text: z.string().trim().min(1).max(4_000),
  kind: z.enum(['answer', 'note']),
  /** The delegation this answers: said once, whether the page or the daemon brings it. */
  delegationId: DelegationId.optional(),
});
const DelegationBody = z.object({
  delegationId: DelegationId,
  missionId: z.string().min(1).max(100),
  request: z.string().trim().min(1).max(20_000),
  fallback: z.string().trim().min(1).max(500),
}).strict();
const VisibilityBody = z.object({ hidden: z.boolean() }).strict();

/** The caller's user id, or `null` once the refusal is sent. */
function caller(req: Request, res: Response): string | null {
  if (!requireAuth(req, res)) return null;
  if (!isPersonAuth(req.auth) || !req.auth.user) {
    forbidden(req, res, { kind: 'account_required', reason: 'a voice call is for a signed-in person' });
    return null;
  }
  if (rejectIfDenied(req, res, 'missions:spawn')) return null;
  return req.auth.user.id;
}

function refuse(res: Response, error: unknown): void {
  if (error instanceof VoiceError) {
    res.status(error.status).json(error.body);
    return;
  }
  console.warn(`[gpt-live] codex route failed: ${error instanceof Error ? error.name : 'error'}`);
  res.status(500).json(failed().body);
}

function callId(req: Request, res: Response): string | null {
  const parsed = CallId.safeParse(req.params.id);
  if (parsed.success) return parsed.data;
  refuse(res, callNotFound());
  return null;
}

export function registerCodexRoutes(router: Router, voice: CodexVoice): void {
  router.get('/api/gpt-live/codex/status', async (req: Request, res: Response) => {
    const userId = caller(req, res);
    if (!userId) return;
    try {
      res.json({ ...await voice.status(userId), required: MIN_CODEX_VERSION });
    } catch (error) {
      refuse(res, error);
    }
  });

  router.post('/api/gpt-live/codex/calls', async (req: Request, res: Response) => {
    const userId = caller(req, res);
    if (!userId) return;
    const parsed = SessionBody.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('gpt_live_session_invalid', 'an SDP offer is required, with at most 40 history messages')); return; }
    if (!settingBool(GPT_LIVE_SETTING)) { res.status(409).json(apiError('gpt_live_disabled', 'GPT-Live is disabled')); return; }
    if (settingStr(GPT_LIVE_SOURCE_SETTING) !== 'codex') { res.status(409).json(apiError('gpt_live_codex_not_selected', 'the voice conversation is set to use an API key')); return; }
    const { sdp, instructions, history = [] } = parsed.data;
    try {
      res.status(201).json(await voice.start(userId, { sdp, prompt: voicePrompt('codex', instructions), history }));
    } catch (error) {
      refuse(res, error);
    }
  });

  // Held for a few seconds when nothing happened; also the call's heartbeat.
  router.get('/api/gpt-live/codex/calls/:id/events', async (req: Request, res: Response) => {
    const userId = caller(req, res);
    if (!userId) return;
    const id = callId(req, res);
    if (!id) return;
    const query = EventsQuery.safeParse(req.query);
    if (!query.success) { res.status(400).json(apiError('gpt_live_session_invalid', 'after must be a positive integer')); return; }
    try {
      res.json(await voice.poll(userId, id, query.data.after));
    } catch (error) {
      refuse(res, error);
    }
  });

  router.post('/api/gpt-live/codex/calls/:id/speech', async (req: Request, res: Response) => {
    const userId = caller(req, res);
    if (!userId) return;
    const id = callId(req, res);
    if (!id) return;
    const parsed = SpeechBody.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('gpt_live_session_invalid', 'a text (4000 characters max) and a kind are required')); return; }
    try {
      await voice.speak(userId, id, parsed.data.text, parsed.data.kind, parsed.data.delegationId);
      res.status(204).end();
    } catch (error) {
      refuse(res, error);
    }
  });

  // A phone may freeze the page before the agent answers: the page names the
  // mission at once, and the daemon takes the answer to the voice itself.
  router.post('/api/gpt-live/codex/calls/:id/delegations', (req: Request, res: Response) => {
    const userId = caller(req, res);
    if (!userId) return;
    const id = callId(req, res);
    if (!id) return;
    const parsed = DelegationBody.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('gpt_live_session_invalid', 'a delegation, its mission, its request and a fallback text are required')); return; }
    const { delegationId, missionId, request, fallback } = parsed.data;
    const viewer = viewerFromRequest(req);
    const readable = (): boolean => !!scopedDb(viewer).getMission(missionId);
    // Someone else's mission and a missing one get the same answer.
    if (!readable()) { res.status(404).json(apiError('mission_not_found', 'mission not found')); return; }
    try {
      voice.expect(userId, id, delegationId, {
        missionId,
        fallback,
        // Asked again at delivery: access may be withdrawn during a call.
        read: (since) => (readable() ? turnAnswer(dbApi.listEvents(missionId), request, since) : null),
      });
      res.status(204).end();
    } catch (error) {
      refuse(res, error);
    }
  });

  router.post('/api/gpt-live/codex/calls/:id/visibility', (req: Request, res: Response) => {
    const userId = caller(req, res);
    if (!userId) return;
    const id = callId(req, res);
    if (!id) return;
    const parsed = VisibilityBody.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('gpt_live_session_invalid', 'hidden must be a boolean')); return; }
    try {
      voice.setHidden(userId, id, parsed.data.hidden);
      res.status(204).end();
    } catch (error) {
      refuse(res, error);
    }
  });

  router.delete('/api/gpt-live/codex/calls/:id', (req: Request, res: Response) => {
    const userId = caller(req, res);
    if (!userId) return;
    const id = callId(req, res);
    if (!id) return;
    try {
      voice.stop(userId, id);
      res.status(204).end();
    } catch (error) {
      refuse(res, error);
    }
  });
}
