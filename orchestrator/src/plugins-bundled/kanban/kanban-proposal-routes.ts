/**
 * An agent's proposals of a Kanban pipeline or a step template
 * (`kanban-proposals.ts`): proposing, and reading the outcome.
 *
 * Authentication, declared by every route: an identity first (401), then
 *
 * - proposing: a mission's own token only (403 otherwise: a person writes
 *   from the editor, the operator's CLI writes directly), with `kanban:read`;
 *   nothing is stored as a pipeline or a template;
 * - reading an outcome: the mission that proposed it, or the person it was
 *   proposed to; anyone else gets 404, as for a proposal that does not exist.
 *
 * Accepting and dismissing are NOT here: they go through the person's
 * browser on the shared resolve route of the layout proposals
 * (`POST /api/layout/proposals/:id/resolve`, a session or nothing), whose
 * accept the daemon runs with that person's rights (`kanban-proposals.ts`).
 * No MCP tool and no CLI command accepts a proposal.
 */
import type { Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { dbApi } from '../../db.js';
import { isPersonAuth, rejectIfDenied, requireAuth } from '../../users/identity.js';
import { kanbanProposalOutcome, proposePipeline, proposeStepTemplate, registerKanbanProposalKinds } from './kanban-proposals.js';

const ProposalId = z.uuid();

export function registerKanbanProposalRoutes(app: Router): void {
  registerKanbanProposalKinds();

  // Auth: identity, a mission's token, `kanban:read`.
  app.post('/api/kanban/pipeline-proposals', (req, res) => {
    if (!requireAuth(req, res) || rejectIfDenied(req, res, 'kanban:read')) return;
    res.setHeader('Cache-Control', 'no-store');
    const out = proposePipeline(req, req.body);
    res.status(out.status).json(out.body);
  });

  // Auth: identity, a mission's token, `kanban:read`.
  app.post('/api/kanban/step-proposals', (req, res) => {
    if (!requireAuth(req, res) || rejectIfDenied(req, res, 'kanban:read')) return;
    res.setHeader('Cache-Control', 'no-store');
    const out = proposeStepTemplate(req, req.body);
    res.status(out.status).json(out.body);
  });

  // Auth: identity; the proposing mission's token, or the person it was proposed to.
  app.get('/api/kanban/proposals/:id', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    res.setHeader('Cache-Control', 'no-store');
    const id = ProposalId.safeParse(req.params.id);
    const row = id.success ? dbApi.getLayoutProposal(id.data.toLowerCase()) : undefined;
    const mine = !!row && (auth.missionId
      ? auth.missionId === row.mission_id
      : isPersonAuth(auth) && auth.user?.id === row.owner_user_id);
    const outcome = row && mine ? kanbanProposalOutcome(row) : null;
    if (!outcome) { res.status(404).json(apiError('kanban_proposal_not_found', 'Kanban proposal not found')); return; }
    res.json({ proposal: outcome });
  });
}
