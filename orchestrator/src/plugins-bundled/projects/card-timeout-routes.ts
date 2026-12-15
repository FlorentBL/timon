/**
 * `/api/projects/:slug/card-timeout`: the delay before an autonomous mission's
 * Allow / Deny card of this project is auto-denied (issue #79).
 *
 *   GET    → { project, card_timeout_ms, effective_ms }
 *   PUT    { card_timeout_ms: <ms, 0 = never> }
 *   DELETE → back to the global setting
 *
 * `card_timeout_ms` is null when the project follows the global setting.
 * `effective_ms` is what a card of this project waits now, the hard clamp
 * (80 % of "Blocked turn before reap") included. Reading needs
 * `projects:read`, writing `projects:manage`; never anonymous.
 */
import type express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { cardTimeoutMs } from '../../permissions.js';
import { MAX_CARD_TIMEOUT_MS, projectCardTimeoutMs, setProjectCardTimeoutMs } from '../../project-card-timeout.js';
import { listProjects } from '../../projects.js';
import { auditRequest } from '../../users/audit-actor.js';
import { rejectIfDenied, rejectIfProjectDenied, rejectUnlessAny } from '../../users/identity.js';

const putSchema = z.object({ card_timeout_ms: z.number().int().min(0).max(MAX_CARD_TIMEOUT_MS) }).strict();
const SlugSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);

function targetProject(req: Request, res: Response): string | null {
  const raw = String(req.params.slug ?? '');
  const slug = SlugSchema.safeParse(raw);
  if (!slug.success || !listProjects().includes(slug.data)) {
    res.status(404).json(apiError('project_not_found', `project not found: ${raw}`));
    return null;
  }
  return slug.data;
}

function rejectAnonymous(req: Request, res: Response): boolean {
  if (req.auth) return false;
  res.status(401).json({ error: 'unauthorized' });
  return true;
}

function view(project: string): Record<string, unknown> {
  const stored = projectCardTimeoutMs(project);
  return { project, card_timeout_ms: stored, effective_ms: cardTimeoutMs('Bash', true, stored) };
}

export function registerProjectCardTimeoutRoutes(app: express.IRouter): void {
  app.get('/api/projects/:slug/card-timeout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (rejectAnonymous(req, res)) return;
    if (rejectUnlessAny(req, res, ['projects:read', 'projects:manage'])) return;
    const project = targetProject(req, res);
    if (!project || rejectIfProjectDenied(req, res, project, 'view')) return;
    res.json(view(project));
  });

  const write = (req: Request, res: Response, ms: number | null): void => {
    res.setHeader('Cache-Control', 'no-store');
    if (rejectAnonymous(req, res)) return;
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    const project = targetProject(req, res);
    if (!project || rejectIfProjectDenied(req, res, project, 'administer')) return;
    setProjectCardTimeoutMs(project, ms);
    auditRequest(req, 'project.card_timeout', `project:${project} ${ms === null ? 'global' : `${ms} ms`}`);
    res.json(view(project));
  };

  app.put('/api/projects/:slug/card-timeout', (req, res) => {
    if (rejectAnonymous(req, res)) return;
    const body = putSchema.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json(apiError('card_timeout_invalid', `expected { card_timeout_ms: integer between 0 and ${MAX_CARD_TIMEOUT_MS} }`));
      return;
    }
    write(req, res, body.data.card_timeout_ms);
  });

  app.delete('/api/projects/:slug/card-timeout', (req, res) => write(req, res, null));
}
