/**
 * Routes of the journeys the person taught ("Show Timon once"). Every route is the extension's, on its
 * own token (`tcx_…`, checked by the gate in `chrome-extension/auth.ts` before anything else).
 *
 *   GET  /api/chrome-extension/skills   the journeys taught from Chrome: agents, start URL and routine
 *   POST /api/chrome-extension/skills   create a skill from recorded steps, attach it to an agent,
 *                                       and optionally schedule a routine that reminds the person to replay it
 *
 * A skill is a file every attached agent reads, and an attachment rewrites that agent's prompt: the
 * account needs `skills:manage` and `agents:manage`, the same rights the app asks for. A routine is a
 * schedule trigger with a `notify` action only (`triggers:manage`): the replay itself needs a lent tab,
 * which only the person can give, so the routine opens the tab and asks; it never acts alone.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { listAgents, teamVisibleAgents } from '../../agent.js';
import { extensionGrant } from '../../chrome-extension/auth.js';
import {
  ROUTINE_MARKER, TAUGHT_SKILL_PREFIX, TeachBody, cronOf, renderTaughtSkill, secretStep, skillIdFor,
} from '../../chrome-extension/taught-skill.js';
import { getSkill, listSkills, SkillExistsError, upsertSkill } from '../../skills.js';
import { listSkillAttachments, putSkillAttachment } from '../../skill-attachments.js';
import { insertTrigger, listTriggerRows, parseTrigger, type TriggerRow } from '../../triggers/store.js';
import { nextScheduleAt } from '../../triggers/engine.js';
import { scheduleCadenceProblem } from '../../triggers/schema.js';
import { requestHasPermission } from '../../users/identity.js';
import { rejectIfAgentDenied } from '../../users/sharing-gate.js';

const ATTEMPTS = 20;

function invalid(res: Response, issues?: z.ZodIssue[]): void {
  res.status(400).json({ ...apiError('invalid_request', 'invalid request'), ...(issues ? { issues: issues.map((i) => `${i.path.join('.')}: ${i.message}`) } : {}) });
}

/** What the extension needs of a routine: when it last fired, so it can bring the person back. */
function routineView(row: TriggerRow) {
  const trigger = parseTrigger(row);
  if (!trigger || trigger.source !== 'schedule') return null;
  return { id: row.id, cron: trigger.config.cron, tz: trigger.config.tz ?? null, enabled: trigger.enabled, last_run_at: row.last_run_at, next_run_at: row.next_run_at };
}

/** The routines of this account, by the skill their notification names. */
function routinesOf(userId: string): Map<string, ReturnType<typeof routineView>> {
  const out = new Map<string, ReturnType<typeof routineView>>();
  for (const row of listTriggerRows({ source: 'schedule', ownerId: userId })) {
    const trigger = parseTrigger(row);
    const action = trigger?.actions.find((a) => a.type === 'notify');
    const marked = action?.type === 'notify' ? action.body?.split('\n').find((l) => l.startsWith(ROUTINE_MARKER)) : undefined;
    if (marked) out.set(marked.slice(ROUTINE_MARKER.length).trim(), routineView(row));
  }
  return out;
}

function createSkill(name: string, build: (id: string) => string): string {
  for (let n = 1; n <= ATTEMPTS; n++) {
    const id = skillIdFor(name, n === 1 ? '' : `-${n}`);
    try {
      upsertSkill(id, build(id), { createOnly: true });
      return id;
    } catch (err) {
      if (!(err instanceof SkillExistsError)) throw err;
    }
  }
  throw new SkillExistsError(skillIdFor(name));
}

function missing(req: Request, res: Response, permission: string): boolean {
  if (requestHasPermission(req, permission)) return false;
  res.status(403).json(apiError('permission_denied', `This account is not allowed to do that (${permission}).`, { permission }));
  return true;
}

export function registerSkillsRoutes(app: Router): void {
  app.get('/api/chrome-extension/skills', (req, res) => {
    if (missing(req, res, 'skills:manage')) return;
    const routines = routinesOf(extensionGrant(req)!.user.id);
    const attached = listSkillAttachments({ scope: 'agent' });
    const skills = listSkills().filter((s) => s.id.startsWith(TAUGHT_SKILL_PREFIX)).map((s) => ({
      id: s.id, title: s.title, updated_at: s.updated_at,
      // Where a replay starts, for the tab a routine opens.
      start_url: /^Start at (https?:\/\/\S+)$/m.exec(getSkill(s.id)?.content ?? '')?.[1] ?? null,
      agents: attached.filter((a) => a.skill === s.id && !a.exclude).map((a) => a.target),
      routine: routines.get(s.id) ?? null,
    }));
    res.json({ skills });
  });

  app.post('/api/chrome-extension/skills', (req, res) => {
    const body = TeachBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error.issues);
    const b = body.data;
    if (missing(req, res, 'skills:manage') || missing(req, res, 'agents:manage')) return;
    if (b.routine && missing(req, res, 'triggers:manage')) return;
    // Whatever the panel said: a value that is a card number is a variable, never a line of a file every agent reads.
    if (secretStep(b.steps) >= 0) {
      res.status(422).json(apiError('secret_in_steps', 'A typed value looks like a secret: make it a variable.'));
      return;
    }
    if (!teamVisibleAgents(listAgents(), null).some((a) => a.name === b.agent)) {
      res.status(404).json(apiError('agent_not_found', 'agent not found'));
      return;
    }
    // Teaching an agent a skill changes it: `edit` on its project, a 404 outside it.
    if (rejectIfAgentDenied(req, res, b.agent, 'edit')) return;
    const grant = extensionGrant(req)!;
    let cron: string | null = null;
    if (b.routine) {
      cron = cronOf(b.routine);
      const problem = scheduleCadenceProblem(cron, b.routine.tz);
      if (problem) return invalid(res, [{ code: 'custom', path: ['routine'], message: problem }]);
      try { nextScheduleAt({ cron, tz: b.routine.tz }, Date.now()); } catch {
        return invalid(res, [{ code: 'custom', path: ['routine', 'tz'], message: 'unknown time zone' }]);
      }
    }
    let skill: string;
    try {
      skill = createSkill(b.name, (id) => renderTaughtSkill(id, b));
    } catch (err) {
      if (err instanceof SkillExistsError) {
        res.status(409).json(apiError('skill_exists', 'A skill with this name already exists: rename the journey.'));
        return;
      }
      throw err;
    }
    putSkillAttachment({ skill, scope: 'agent', target: b.agent, mode: 'include', exclude: false });
    let routine: ReturnType<typeof routineView> = null;
    if (b.routine && cron) {
      const config = { cron, ...(b.routine.tz ? { tz: b.routine.tz } : {}) };
      const row = insertTrigger({
        name: `Replay: ${b.name}`.slice(0, 120), slug: null, source: 'schedule', enabled: true, config, filter: null,
        // Only a notification: the replay needs the person to lend the tab, so the routine never acts on its own.
        actions: [{ type: 'notify', title: b.name.slice(0, 200), body: `${ROUTINE_MARKER}${skill}`, level: 'report' }],
        secret: null, ownerUserId: grant.user.id, createdBy: 'user', creatorAgent: null, actingAgent: null,
        grants: ['notify'], nextRunAt: nextScheduleAt(config, Date.now()),
      });
      routine = routineView(row);
    }
    res.status(201).json({ skill: { id: skill, agent: b.agent, steps: b.steps.length, routine } });
  });
}
