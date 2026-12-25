/**
 * The Kanban step templates of an account (`kanban-step-templates.ts`): list,
 * read, create, change, duplicate, delete, under `/api/kanban/steps`.
 *
 * Authentication, declared by every route, as for the pipelines
 * (`kanban-pipeline-routes.ts`): an identity first (401), then
 *
 * - reading: `kanban:read`, which a mission token holds; someone else's
 *   template answers 404;
 * - writing: `kanban-pipelines:manage`, never a mission's (a mission-bound
 *   token is refused even when its lineage would resolve as a superadmin): a
 *   template decides what pipelines run unattended, models included. The
 *   daemon token is the operator's CLI and passes as the superadmin it is.
 *
 * The body is checked after the rights. A refused template answers 400 with
 * every issue by path; no message repeats a value or a key the caller chose.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { KanbanPipelineError } from '../../kanban-pipelines.js';
import {
  createStepTemplate, deleteStepTemplate, duplicateStepTemplate, getStepTemplate, listStepTemplates, updateStepTemplate,
  type KanbanStepTemplate, type KanbanStepTemplateWriteOptions,
} from '../../kanban-step-templates.js';
import { auditRequest } from '../../users/audit-actor.js';
import { isPrivilegedCaller, overrideAuthority, pipelineLlmRefusal, rejectOverride } from '../../users/privileged-overrides.js';
import { viewerFromRequest } from '../../users/identity.js';
import { readable, writable } from './kanban-pipeline-routes.js';

const WHAT = 'a Kanban step template';

/** The writer's own override grid judges the models a template selects. */
export function writeOptions(req: Request): KanbanStepTemplateWriteOptions {
  if (isPrivilegedCaller(req)) return {};
  const authority = overrideAuthority(req);
  return { authorize: (t) => pipelineLlmRefusal([t], authority) };
}

function describeIssues(issues: { path: (string | number)[]; message: string }[]): string {
  return issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
}

function answerError(req: Request, res: Response, err: unknown): void {
  if (err instanceof KanbanPipelineError) {
    switch (err.code) {
      case 'denied':
        rejectOverride(req, res, 'kanban_step_template.override_denied', null, err.message);
        return;
      case 'invalid': {
        const detail = err.issues.length ? describeIssues(err.issues) : err.message;
        res.status(400).json({ ...apiError('kanban_step_template_invalid', `invalid step template: ${detail}`, { detail }), issues: err.issues });
        return;
      }
      case 'not_found':
        res.status(404).json(apiError('kanban_step_template_not_found', 'Kanban step template not found'));
        return;
      case 'forbidden':
        res.status(403).json(apiError('kanban_step_template_read_only', err.message, { detail: err.message }));
        return;
      case 'conflict':
        res.status(409).json(apiError('kanban_step_template_conflict', err.message, { detail: err.message }));
        return;
    }
  }
  // Never logged as text: an unexpected failure may quote the body.
  const kind = err instanceof Error ? err.name : typeof err;
  console.error(`[kanban] Kanban step template request failed (${kind})`);
  res.status(500).json(apiError('kanban_step_template_failed', 'the Kanban step template request failed'));
}

/** What a template answers as: its definition and who owns it. */
function view(t: KanbanStepTemplate) {
  return { ...t.template, builtin: t.builtin, owner_user_id: t.owner_user_id, created_at: t.created_at, updated_at: t.updated_at };
}

function idParam(req: Request): string {
  return String(req.params.id ?? '');
}

/** `?version=` when it is a version number; anything else reads as the latest. */
const versionQuery = z.coerce.number().int().min(1).max(999_999_999);

export function registerKanbanStepTemplateRoutes(app: Router): void {
  // Auth: identity and `kanban:read`.
  app.get('/api/kanban/steps', (req, res) => {
    if (!readable(req, res)) return;
    res.json({ templates: listStepTemplates(viewerFromRequest(req)).map(view) });
  });

  // Auth: identity and `kanban:read`; another account's template is a 404.
  app.get('/api/kanban/steps/:id', (req, res) => {
    if (!readable(req, res)) return;
    const version = versionQuery.safeParse(req.query.version);
    const template = getStepTemplate(idParam(req), viewerFromRequest(req), version.success ? version.data : null);
    if (!template) { res.status(404).json(apiError('kanban_step_template_not_found', 'Kanban step template not found')); return; }
    res.json({ template: view(template) });
  });

  // Auth: identity, no mission, `kanban-pipelines:manage`.
  app.post('/api/kanban/steps', (req, res) => {
    if (!writable(req, res, WHAT)) return;
    try {
      const created = createStepTemplate(req.body, viewerFromRequest(req), writeOptions(req));
      auditRequest(req, 'kanban_step_template.create', created.template.id);
      res.status(201).json({ template: view(created) });
    } catch (err) {
      answerError(req, res, err);
    }
  });

  // Auth: identity, no mission, `kanban-pipelines:manage`; the owner or a superadmin.
  app.patch('/api/kanban/steps/:id', (req, res) => {
    if (!writable(req, res, WHAT)) return;
    try {
      const updated = updateStepTemplate(idParam(req), req.body, viewerFromRequest(req), writeOptions(req));
      auditRequest(req, 'kanban_step_template.update', `${updated.template.id} v${updated.template.version}`);
      res.json({ template: view(updated) });
    } catch (err) {
      answerError(req, res, err);
    }
  });

  // Auth: identity, no mission, `kanban-pipelines:manage`; a source the caller sees.
  app.post('/api/kanban/steps/:id/duplicate', (req, res) => {
    if (!writable(req, res, WHAT)) return;
    try {
      const copy = duplicateStepTemplate(idParam(req), req.body ?? {}, viewerFromRequest(req), writeOptions(req));
      auditRequest(req, 'kanban_step_template.duplicate', `${idParam(req)} -> ${copy.template.id}`);
      res.status(201).json({ template: view(copy) });
    } catch (err) {
      answerError(req, res, err);
    }
  });

  // Auth: identity, no mission, `kanban-pipelines:manage`; the owner or a superadmin.
  app.delete('/api/kanban/steps/:id', (req, res) => {
    if (!writable(req, res, WHAT)) return;
    try {
      deleteStepTemplate(idParam(req), viewerFromRequest(req));
      auditRequest(req, 'kanban_step_template.delete', idParam(req));
      res.json({ ok: true, id: idParam(req) });
    } catch (err) {
      answerError(req, res, err);
    }
  });
}
