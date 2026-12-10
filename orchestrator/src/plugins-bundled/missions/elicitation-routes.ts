/**
 * The MCP elicitations waiting on a person (`elicitations.ts`): list, answer.
 *
 * Authentication: both routes need an identity (401 without one), and see only
 * the missions the caller can read (`scopedDb`): unknown and foreign answer
 * the same 404. Only a PERSON (browser session, paired device) may `accept`:
 * an accept is the user's confirmation sent to the MCP server, and a token
 * (a mission's own, a plugin's, the daemon's) is never the user. Any caller
 * that sees the mission may `decline` or `cancel` — refusing is always safe.
 */
import type express from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import {
  answerElicitation, ELICITATION_WITHDRAWN_MESSAGE, getElicitation, listElicitations, MAX_ELICITATION_VALUE_CHARS,
  withdrawnElicitationMission,
} from '../../elicitations.js';
import { forbidden, isPersonAuth, requireAuth, viewerFromRequest } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';

const ValueSchema = z.union([
  z.string().max(MAX_ELICITATION_VALUE_CHARS),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(MAX_ELICITATION_VALUE_CHARS)).max(100),
]);

export const ElicitationAnswerSchema = z.object({
  action: z.enum(['accept', 'decline', 'cancel']),
  content: z.record(z.string().min(1).max(200), ValueSchema)
    .refine((c) => Object.keys(c).length <= 50, 'too many fields')
    .optional(),
}).strict();

export function registerElicitationRoutes(app: express.IRouter): void {
  // Auth: any identity; lists only the missions it can read.
  app.get('/api/elicitations', (req, res) => {
    if (!requireAuth(req, res)) return;
    const missionId = typeof req.query.mission_id === 'string' ? req.query.mission_id : undefined;
    const scope = scopedDb(viewerFromRequest(req));
    res.json({ pending: listElicitations(missionId).filter((e) => !!scope.getMission(e.missionId)) });
  });

  // Auth: an identity that can read the mission; `accept` from a person only.
  app.post('/api/elicitations/:id/answer', (req, res) => {
    if (!requireAuth(req, res)) return;
    const parsed = ElicitationAnswerSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json(apiError('elicitation_answer_invalid', 'body must be { action: "accept" | "decline" | "cancel", content? }'));
      return;
    }
    const body = parsed.data;
    if (body.action === 'accept' && !isPersonAuth(req.auth)) {
      forbidden(req, res, {
        kind: 'scope',
        reason: 'only a person can accept an MCP elicitation',
        hint: 'Let the user answer it, or answer "decline" or "cancel".',
      });
      return;
    }
    const view = getElicitation(req.params.id);
    const viewer = viewerFromRequest(req);
    // The agent gave the request up while the card was still shown: say so,
    // rather than "already answered", to whoever can read the mission.
    const withdrawnFrom = view ? undefined : withdrawnElicitationMission(req.params.id);
    if (withdrawnFrom && scopedDb(viewer).getMission(withdrawnFrom)) {
      res.status(409).json(apiError('elicitation_withdrawn', ELICITATION_WITHDRAWN_MESSAGE));
      return;
    }
    if (!view || !scopedDb(viewer).getMission(view.missionId)) {
      res.status(404).json(apiError('elicitation_gone', 'elicitation not found (already answered or expired)'));
      return;
    }
    const result = answerElicitation(view.id, body, { kind: 'user', id: viewer?.id ?? null });
    if (!result.ok) {
      if (result.code === 'not_found') res.status(404).json(apiError('elicitation_gone', result.message));
      else if (result.code === 'withdrawn') res.status(409).json(apiError('elicitation_withdrawn', result.message));
      else res.status(400).json(apiError('elicitation_content_invalid', result.message));
      return;
    }
    res.json({ ok: true, action: body.action });
  });
}
