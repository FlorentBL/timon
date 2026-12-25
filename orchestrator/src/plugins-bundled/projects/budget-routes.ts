/**
 * `/api/projects/:slug/budget`: the project's optional token budget (issue #87).
 *
 *   GET    → { project, budget: { tokens, period } | null, used, reached }
 *   PUT    { tokens, period: 'day' | 'week' }
 *   DELETE → no budget
 *
 * `used` is what the project consumed over the budget's window (null without a
 * budget: nothing is computed). Same rights as the project's other settings:
 * reading needs `projects:read`, writing `projects:manage`; never anonymous.
 */
import type express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { budgetStatus, MAX_BUDGET_TOKENS, projectBudget, setProjectBudget, type ProjectBudget } from '../../project-budget.js';
import { listProjects } from '../../projects.js';
import { auditRequest } from '../../users/audit-actor.js';
import { rejectIfDenied, rejectIfProjectDenied, rejectUnlessAny } from '../../users/identity.js';

const putSchema = z.object({
  tokens: z.number().int().min(1).max(MAX_BUDGET_TOKENS),
  period: z.enum(['day', 'week']),
}).strict();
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
  const budget = projectBudget(project);
  if (!budget) return { project, budget: null, used: null, reached: false };
  const { used, reached } = budgetStatus(project, budget);
  return { project, budget, used, reached };
}

export function registerProjectBudgetRoutes(app: express.IRouter): void {
  app.get('/api/projects/:slug/budget', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (rejectAnonymous(req, res)) return;
    if (rejectUnlessAny(req, res, ['projects:read', 'projects:manage'])) return;
    const project = targetProject(req, res);
    if (!project || rejectIfProjectDenied(req, res, project, 'view')) return;
    res.json(view(project));
  });

  const write = (req: Request, res: Response, budget: ProjectBudget | null): void => {
    res.setHeader('Cache-Control', 'no-store');
    if (rejectAnonymous(req, res)) return;
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    const project = targetProject(req, res);
    if (!project || rejectIfProjectDenied(req, res, project, 'administer')) return;
    setProjectBudget(project, budget);
    auditRequest(req, 'project.budget', `project:${project} ${budget ? `${budget.tokens} tokens per ${budget.period}` : 'none'}`);
    res.json(view(project));
  };

  app.put('/api/projects/:slug/budget', (req, res) => {
    if (rejectAnonymous(req, res)) return;
    const body = putSchema.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json(apiError('project_budget_invalid', "expected { tokens: positive integer, period: 'day' | 'week' }"));
      return;
    }
    write(req, res, body.data);
  });

  app.delete('/api/projects/:slug/budget', (req, res) => write(req, res, null));
}
