/**
 * A project's adjustments of its Kanban pipelines
 * (`kanban-pipeline-adjustments.ts`), under
 * `/api/kanban/projects/:slug/pipeline-adjustments`.
 *
 * Authentication, declared by every route: an identity first (401), then a
 * project the daemon knows (404), then
 *
 * - reading: `kanban:read`, as reading a pipeline (a mission may look at what
 *   its chain will run); only the adjustments of pipelines the caller sees;
 * - writing: what writing a pipeline needs (`writable`: never a mission,
 *   `kanban-pipelines:manage`), and the project's own right,
 *   `projects:manage`: the adjustment is a setting of the project. The daemon
 *   token is the operator's CLI and passes as the superadmin it is.
 *
 * A refused adjustment answers 400 with every issue, each naming its field by
 * path (`steps.<step id>.<field>`), never a value the caller sent.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { dbApi } from '../../db.js';
import { apiError } from '../../api-error.js';
import { KanbanPipelineError } from '../../kanban-pipelines.js';
import {
  deleteProjectAdjustment, listProjectAdjustments, putProjectAdjustment, readProjectAdjustment,
} from '../../kanban-pipeline-adjustments.js';
import { auditRequest } from '../../users/audit-actor.js';
import { rejectIfDenied, viewerFromRequest } from '../../users/identity.js';
import { describeIssues, readable, writable, writeOptions } from './kanban-pipeline-routes.js';
import { rejectOverride } from '../../users/privileged-overrides.js';

const slugSchema = z.string().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

/** The project the path names, when the daemon knows it; answers 404 itself. */
function projectParam(req: Request, res: Response): string | null {
  const parsed = slugSchema.safeParse(req.params.slug);
  if (parsed.success) {
    for (const slug of [parsed.data, parsed.data.toLowerCase()]) if (dbApi.getProjectRow(slug)) return slug;
  }
  res.status(404).json(apiError('project_not_found', 'project not found'));
  return null;
}

function idParam(req: Request): string {
  return String(req.params.id ?? '');
}

function answerError(req: Request, res: Response, err: unknown): void {
  if (err instanceof KanbanPipelineError) {
    switch (err.code) {
      case 'denied':
        rejectOverride(req, res, 'kanban_pipeline.override_denied', null, err.message);
        return;
      case 'invalid': {
        const detail = err.issues.length ? describeIssues(err.issues) : err.message;
        res.status(400).json({ ...apiError('kanban_pipeline_adjustment_invalid', `invalid adjustment: ${detail}`, { detail }), issues: err.issues });
        return;
      }
      case 'not_found':
        res.status(404).json(apiError('kanban_pipeline_not_found', 'Kanban pipeline not found'));
        return;
      case 'forbidden':
        res.status(403).json(apiError('kanban_pipeline_read_only', err.message, { detail: err.message }));
        return;
      case 'conflict':
        res.status(409).json(apiError('kanban_pipeline_conflict', err.message, { detail: err.message }));
        return;
    }
  }
  // Not echoed: an unexpected failure may quote the body or a definition.
  const kind = err instanceof Error ? err.name : typeof err;
  console.error(`[kanban] pipeline adjustment request failed (${kind})`);
  res.status(500).json(apiError('kanban_pipeline_adjustment_failed', 'the pipeline adjustment request failed'));
}

/** The write checks of a pipeline, then the project's right. */
function adjustable(req: Request, res: Response): boolean {
  if (!writable(req, res, 'a project\'s adjustment of a Kanban pipeline')) return false;
  return !rejectIfDenied(req, res, 'projects:manage');
}

export function registerKanbanPipelineAdjustmentRoutes(app: Router): void {
  // Auth: identity and `kanban:read`.
  app.get('/api/kanban/projects/:slug/pipeline-adjustments', (req, res) => {
    if (!readable(req, res)) return;
    const project = projectParam(req, res);
    if (!project) return;
    res.json({ adjustments: listProjectAdjustments(project, viewerFromRequest(req)) });
  });

  // Auth: identity and `kanban:read`.
  app.get('/api/kanban/projects/:slug/pipeline-adjustments/:id', (req, res) => {
    if (!readable(req, res)) return;
    const project = projectParam(req, res);
    if (!project) return;
    try {
      const { effective, ...adjustment } = readProjectAdjustment(project, idParam(req), viewerFromRequest(req));
      res.json({ adjustment, effective });
    } catch (err) {
      answerError(req, res, err);
    }
  });

  // Auth: identity, not a mission, `kanban-pipelines:manage` and `projects:manage`.
  app.put('/api/kanban/projects/:slug/pipeline-adjustments/:id', (req, res) => {
    if (!adjustable(req, res)) return;
    const project = projectParam(req, res);
    if (!project) return;
    try {
      const { effective, ...adjustment } = putProjectAdjustment(project, idParam(req), req.body, viewerFromRequest(req), writeOptions(req));
      auditRequest(req, 'kanban_pipeline.adjust', `${project}/${idParam(req)}`);
      res.json({ adjustment, effective });
    } catch (err) {
      answerError(req, res, err);
    }
  });

  // Auth: identity, not a mission, `kanban-pipelines:manage` and `projects:manage`.
  app.delete('/api/kanban/projects/:slug/pipeline-adjustments/:id', (req, res) => {
    if (!adjustable(req, res)) return;
    const project = projectParam(req, res);
    if (!project) return;
    try {
      const removed = deleteProjectAdjustment(project, idParam(req), viewerFromRequest(req));
      if (removed) auditRequest(req, 'kanban_pipeline.adjust_reset', `${project}/${idParam(req)}`);
      res.json({ ok: true, removed });
    } catch (err) {
      answerError(req, res, err);
    }
  });
}
