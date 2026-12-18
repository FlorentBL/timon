/**
 * Module `memory` — TIMON's memory: rules injected at spawn, raw facts,
 * agent and project memories, promotion proposals, agent docs.
 * Tier `core`: the agents' preamble depends on it.
 *
 * Routes extracted verbatim from `index.ts` (step 1.4).
 */
import { createHash } from 'node:crypto';
import { normalizeAgentNameParam } from '../../agent-name-param.js';
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import { AGENT_DOC_MAX_BYTES, canonicalAgentName, deleteDoc, deleteMemory, getAgent, listDocs, listMemory, readDoc, readMemory, writeDoc, writeMemory } from '../../agent.js';
import { dbApi } from '../../db.js';
import { summarizeAuditRuns } from './audit-runs.js';
import { delegatingAgent } from '../../delegation-guard.js';
import { rejectIfDenied, rejectIfProjectDenied, rejectUnlessAny, viewerFromRequest } from '../../users/identity.js';
import { placeVisibility, type SharedPlace } from '../../users/agent-access.js';
import { rejectIfAgentDenied } from '../../users/sharing-gate.js';
import { recordWriteOrigin } from '../../write-origin.js';
import { promptRewriteRefusal, rejectOverride } from '../../users/privileged-overrides.js';
import { scopedDb } from '../../users/scoped-db.js';
import { allOf, teamPlaceVisibility } from '../../users/team-access.js';
import { runBackfill } from '../../memory-backfill.js';
import { MemoryRuleError, addMemoryRule } from '../../memory-rule-add.js';
import { editMemoryRule, memoryOverview, removeMemoryRule, searchMemoryHits } from '../../memory-queries.js';
import { runSynthesisNow } from '../../memory-synthesize.js';
import { deleteProjectMemory, listProjectMemory, readProjectMemory, writeProjectMemory } from '../../projects.js';
import { apiError } from '../../api-error.js';

/**
 * SECU-USERS U-2: agent memory, docs and learnings are secret-bearing
 * (SECURITY.md §6.5) and belong to no owned table, so nothing else scopes
 * them. Reads need `agents:read` (or `manage`); writes are `agents:manage`
 * for an agent and `projects:manage` for a project's shared memory.
 */
const AGENT_READ = ['agents:read', 'agents:manage'] as const;

/** The text parser bounds a `text/plain` doc (the UI); a JSON one (CLI, MCP)
 *  only meets the daemon's 25 MB parser, so the ceiling is enforced on the
 *  content itself, whatever carried it. */
const DOC_MAX_BYTES = AGENT_DOC_MAX_BYTES;

/** `{ content }` from the CLI and MCP; `text/plain` from the UI, where an
 *  empty body arrives as `{}` or nothing: the editor saving an emptied doc.
 *  A JSON `{}` is not that, and must not wipe the doc. */
const jsonDocBodySchema = z.object({ content: z.string() }).strict();
const textDocBodySchema = z.union([z.string(), z.object({}).strict(), z.undefined()]);

/**
 * The agent whose identity docs a write may touch, or `null` once refused.
 * Every `*.md` at the agent root is injected into the missions it runs
 * (`loadIdentityDocs`), so writing one rewrites its prompt: a mission-bound
 * caller obeys the prompt-rewrite guard — itself, or an agent it orchestrates
 * that runs no higher than it (TODO #240) — and only on an agent that exists,
 * since the delegation check lets an unknown target through and `writeDoc`
 * would create its directory. Humans and operators keep `agents:manage` alone.
 */
function docWriteTarget(req: Request<{ name: string; file: string }>, res: Response): string | null {
  if (rejectIfDenied(req, res, 'agents:manage')) return null;
  let name: string;
  let exists: boolean;
  try {
    name = canonicalAgentName(req.params.name);
    exists = getAgent(name) !== null;
  } catch (err) {
    res.status(400).json(apiError('agent_doc_refused', (err as Error).message, { detail: (err as Error).message }));
    return null;
  }
  if (!exists && delegatingAgent(req) !== null) {
    res.status(404).json(apiError('agent_not_found', 'agent not found'));
    return null;
  }
  const refusal = promptRewriteRefusal(req, name);
  if (refusal) {
    rejectOverride(req, res, 'agent.doc_write_denied', `agent:${name}/${req.params.file}`, refusal);
    return null;
  }
  return name;
}

/**
 * The version of a project memory file, as a strong ETag: a digest of its
 * text, so the same text always answers the same version whoever wrote it
 * (the editor, the CLI, an agent writing the file directly), and a missing
 * file one of its own.
 */
function memoryVersion(content: string | null): string {
  if (content === null) return '"absent"';
  return `"${createHash('sha256').update(content, 'utf8').digest('base64url').slice(0, 32)}"`;
}

/** `If-Match` as HTTP reads it: `*` for any existing file, else a list of versions. */
function versionMatches(ifMatch: string, content: string | null): boolean {
  const wanted = ifMatch.split(',').map((tag) => tag.trim()).filter(Boolean);
  if (wanted.includes('*')) return content !== null;
  return wanted.includes(memoryVersion(content));
}

/** Who acts, for a rule's lifecycle event: the agent of a mission, else the account. */
function requestActor(req: Request): { kind: string; id: string | null } {
  const agent = delegatingAgent(req);
  if (agent) return { kind: 'agent', id: agent };
  return req.auth?.user ? { kind: 'user', id: req.auth.user.id } : { kind: 'manual', id: null };
}

/**
 * What the caller may see of memory rows: project sharing for its account, and
 * the team boundary for a mission. Null when nothing is hidden.
 */
function memoryVisibility(req: Request): ((place: SharedPlace) => boolean) | null {
  return allOf(placeVisibility(viewerFromRequest(req)), teamPlaceVisibility(req));
}

/** Whether the caller may see a memory row, by project sharing and team. */
function visibleToCaller(req: Request, place: SharedPlace): boolean {
  const sees = memoryVisibility(req);
  return sees === null || sees(place);
}

/**
 * A rule write lands on a project or one of its agents: the caller's role
 * there must allow `edit`. The answer is the gate's: 404 when the caller may
 * not see that project, 403 `project_role_denied` when its role is too low.
 * True when the answer is sent.
 */
function rejectIfRuleTargetDenied(req: Request, res: Response, place: { project?: unknown; agent?: unknown }): boolean {
  if (typeof place.project === 'string' && place.project && rejectIfProjectDenied(req, res, place.project, 'edit')) return true;
  return typeof place.agent === 'string' && place.agent !== '' && rejectIfAgentDenied(req, res, place.agent, 'edit');
}

export function registerRoutes(app: Router): void {
  // The writer of an agent, for the `agent_*` events its write causes.
  app.use('/api/agents', recordWriteOrigin);
  normalizeAgentNameParam(app);
  app.get('/api/agents/:name/memory', (req, res) => {
    if (rejectUnlessAny(req, res, AGENT_READ)) return;
    try {
      res.json({ files: listMemory(req.params.name) });
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/agents/:name/memory/:file', (req, res) => {
    if (rejectUnlessAny(req, res, AGENT_READ)) return;
    try {
      const content = readMemory(req.params.name, req.params.file);
      if (content === null) {
        res.status(404).json(apiError('memory_file_not_found', 'memory file not found'));
        return;
      }
      res.type('text/plain; charset=utf-8').send(content);
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.put('/api/agents/:name/memory/:file', express.text({ type: '*/*', limit: '2mb' }), (req, res) => {
    if (rejectIfDenied(req, res, 'agents:manage')) return;
    try {
      const content = typeof req.body === 'string' ? req.body : '';
      const info = writeMemory(req.params.name, req.params.file, content);
      res.json(info);
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.delete('/api/agents/:name/memory/:file', (req, res) => {
    if (rejectIfDenied(req, res, 'agents:manage')) return;
    try {
      const ok = deleteMemory(req.params.name, req.params.file);
      if (!ok) {
        res.status(404).json(apiError('memory_file_not_found', 'memory file not found'));
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/projects/:slug/memory', (req, res) => {
    if (rejectUnlessAny(req, res, AGENT_READ)) return;
    try {
      res.json({ files: listProjectMemory(req.params.slug) });
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/projects/:slug/memory/:file', (req, res) => {
    if (rejectUnlessAny(req, res, AGENT_READ)) return;
    try {
      const content = readProjectMemory(req.params.slug, req.params.file);
      // A missing file has a version too: an editor that found nothing and
      // creates the file must not land over one another window created since.
      res.set('ETag', memoryVersion(content));
      if (content === null) {
        res.status(404).json(apiError('memory_file_not_found', 'memory file not found'));
        return;
      }
      res.type('text/plain; charset=utf-8').send(content);
    } catch (err) {
      res.removeHeader('ETag');
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.put('/api/projects/:slug/memory/:file', express.text({ type: '*/*', limit: '2mb' }), (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    try {
      const content = typeof req.body === 'string' ? req.body : '';
      // Optimistic check: a write that names the version it read lands only on
      // that version. Read, compare and write run in this one synchronous turn,
      // so no other request of the daemon can slip between them. A write that
      // names none (an older client, the CLI, an agent) lands as before.
      const ifMatch = req.header('if-match');
      if (ifMatch !== undefined) {
        const current = readProjectMemory(req.params.slug, req.params.file);
        if (!versionMatches(ifMatch, current)) {
          res.set('ETag', memoryVersion(current));
          res.status(409).json(apiError('memory_file_conflict', 'memory file changed since it was read'));
          return;
        }
      }
      const info = writeProjectMemory(req.params.slug, req.params.file, content);
      const version = memoryVersion(content);
      res.set('ETag', version);
      res.json({ ...info, version });
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.delete('/api/projects/:slug/memory/:file', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    try {
      const ok = deleteProjectMemory(req.params.slug, req.params.file);
      if (!ok) {
        res.status(404).json(apiError('memory_file_not_found', 'memory file not found'));
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/memory/overview', (req, res) => {
    try {
      res.json(memoryOverview(viewerFromRequest(req), teamPlaceVisibility(req)));
    } catch (err) {
      res.status(500).json(apiError('memory_read_failed', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/agents/:name/learnings', (req, res) => {
    if (rejectUnlessAny(req, res, AGENT_READ)) return;
    try {
      res.json({ facts: dbApi.groupedLearnings(req.params.name) });
    } catch (err) {
      res.status(400).json(apiError('memory_file_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.post('/api/memory/projects/:slug/proposals/:hash', (req, res) => {
    try {
      const id = Number(req.params.hash);
      const action = (req.body as { action?: string } | undefined)?.action;
      if (action !== 'accept' && action !== 'reject') {
        res.status(400).json(apiError('proposal_action_invalid', 'action must be accept|reject'));
        return;
      }
      if (!Number.isInteger(id)) { res.status(400).json(apiError('proposal_id_invalid', 'invalid proposal id')); return; }
      const p = scopedDb(viewerFromRequest(req)).getProposal(id);
      // A proposal about a project the caller may not see answers like a missing one.
      if (!p || !visibleToCaller(req, p)) { res.status(404).json(apiError('proposal_not_found', 'proposal not found')); return; }
      if (rejectIfRuleTargetDenied(req, res, p)) return;
      const status = action === 'accept' ? 'accepted' : 'rejected';
      const changed = p.status === 'pending';
      if (changed) dbApi.decideProposal(id, status);
      res.json({ ok: true, changed, status });
    } catch (err) {
      res.status(400).json(apiError('proposal_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.post('/api/memory/proposals/:id', (req, res) => {
    try {
      const id = Number(req.params.id);
      const action = (req.body as { action?: string } | undefined)?.action;
      if (action !== 'accept' && action !== 'reject') {
        res.status(400).json(apiError('proposal_action_invalid', 'action must be accept|reject')); return;
      }
      if (!Number.isInteger(id)) { res.status(400).json(apiError('proposal_id_invalid', 'invalid proposal id')); return; }
      const p = scopedDb(viewerFromRequest(req)).getProposal(id);
      // A proposal about a project the caller may not see answers like a missing one.
      if (!p || !visibleToCaller(req, p)) { res.status(404).json(apiError('proposal_not_found', 'proposal not found')); return; }
      if (rejectIfRuleTargetDenied(req, res, p)) return;
      const status = action === 'accept' ? 'accepted' : 'rejected';
      const changed = p.status === 'pending';
      if (changed) dbApi.decideProposal(id, status);
      res.json({ ok: true, changed, status });
    } catch (err) { res.status(400).json(apiError('proposal_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.post('/api/memory/rules', (req, res) => {
    if (rejectIfRuleTargetDenied(req, res, (req.body ?? {}) as Record<string, unknown>)) return;
    try {
      const rule = addMemoryRule((req.body ?? {}) as Record<string, unknown>, { actor: requestActor(req) });
      res.status(201).json({ ok: true, rule });
    } catch (err) {
      if (err instanceof MemoryRuleError) {
        res.status(err.status).json({ ...apiError('memory_rule_refused', err.message, { detail: err.message }), duplicate: err.duplicate ?? null });
        return;
      }
      res.status(400).json(apiError('memory_rule_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/memory/rules', (req, res) => {
    try {
      const opts: Parameters<typeof dbApi.listRules>[0] = {};
      if (typeof req.query.scope === 'string' && req.query.scope) opts.scope = req.query.scope;
      if (typeof req.query.project === 'string' && req.query.project) opts.project = req.query.project;
      if (typeof req.query.agent === 'string' && req.query.agent) opts.agent = req.query.agent;
      // Project sharing: the rules of a project the caller may not see, or of its agents, are left out; so are those of an agent of another team, for a mission.
      const sees = memoryVisibility(req);
      const rules = dbApi.listRules(opts);
      res.json({ rules: sees === null ? rules : rules.filter(sees) });
    } catch (err) { res.status(400).json(apiError('memory_rule_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.delete('/api/memory/rules/:id', (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) { res.status(400).json(apiError('rule_id_invalid', 'invalid rule id')); return; }
      const rule = dbApi.getRule(id);
      if (rule && !visibleToCaller(req, rule)) { res.status(404).json(apiError('rule_not_found', 'rule not found')); return; }
      if (rule && rejectIfRuleTargetDenied(req, res, rule)) return;
      const removed = removeMemoryRule(id, requestActor(req));
      if (!removed) { res.status(404).json(apiError('rule_not_found', 'rule not found')); return; }
      // `fresh_conversation`: the agents whose next mission starts without their old session.
      res.json({ ok: true, deleted: removed.rule, fresh_conversation: removed.freshConversation });
    } catch (err) { res.status(400).json(apiError('memory_rule_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.patch('/api/memory/rules/:id', (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) { res.status(400).json(apiError('rule_id_invalid', 'invalid rule id')); return; }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const rule = dbApi.getRule(id);
      if (rule && !visibleToCaller(req, rule)) { res.status(404).json(apiError('rule_not_found', 'rule not found')); return; }
      // Both where the rule is and where the patch moves it must be the caller's to edit.
      if (rule && rejectIfRuleTargetDenied(req, res, rule)) return;
      if (rejectIfRuleTargetDenied(req, res, b)) return;
      const patch: Parameters<typeof dbApi.updateRule>[1] = {};
      for (const k of ['scope', 'project', 'agent', 'role', 'kind', 'text', 'tier', 'status'] as const) {
        if (k in b) (patch as Record<string, unknown>)[k] = b[k];
      }
      if ('supersedes' in b) patch.supersedes = b.supersedes == null ? null : Number(b.supersedes);
      const edited = editMemoryRule(id, patch);
      if (!edited) { res.status(404).json(apiError('rule_not_found', 'rule not found')); return; }
      res.json({ ...edited.rule, fresh_conversation: edited.freshConversation });
    } catch (err) { res.status(400).json(apiError('memory_rule_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.get('/api/memory/audit', (req, res) => {
    try {
      const runId = typeof req.query.run === 'string' ? req.query.run : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const sees = memoryVisibility(req);
      const rows = dbApi.listMemoryAudit({ runId, limit });
      const audit = sees === null ? rows : rows.filter(sees);
      // `view=runs`: the same window and the same filter, summed up per pass
      // (the memory page's latest passes) instead of every line.
      if (req.query.view === 'runs') { res.json({ runs: summarizeAuditRuns(audit) }); return; }
      res.json({ audit });
    } catch (err) { res.status(500).json(apiError('memory_read_failed', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.post('/api/memory/backfill', (req, res) => {
    const b = (req.body ?? {}) as { project?: string; onlyGlobal?: boolean; dryRun?: boolean };
    runBackfill({ project: b.project, onlyGlobal: b.onlyGlobal, dryRun: b.dryRun })
      .then((r) => res.json({ ok: true, ...r }))
      .catch((err) => res.status(500).json(apiError('memory_backfill_failed', (err as Error).message, { detail: (err as Error).message })));
  });

  app.post('/api/memory/synthesize', (_req, res) => {
    runSynthesisNow()
      .then(() => res.json({ ok: true }))
      .catch((err) => res.status(500).json(apiError('memory_synthesis_failed', (err as Error).message, { detail: (err as Error).message })));
  });

  app.get('/api/memory/search', (req, res) => {
    try {
      res.json(searchMemoryHits(String((req.query.q as string) ?? ''), undefined, viewerFromRequest(req), teamPlaceVisibility(req)));
    } catch (err) {
      res.status(500).json(apiError('memory_search_failed', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/agents/:name/docs', (req, res) => {
    if (rejectUnlessAny(req, res, AGENT_READ)) return;
    try {
      res.json({ files: listDocs(req.params.name) });
    } catch (err) {
      res.status(400).json(apiError('agent_doc_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/agents/:name/docs/:file', (req, res) => {
    if (rejectUnlessAny(req, res, AGENT_READ)) return;
    try {
      const content = readDoc(req.params.name, req.params.file);
      if (content === null) {
        res.status(404).json(apiError('agent_doc_not_found', 'doc not found'));
        return;
      }
      // The CLI and MCP read JSON: a doc whose text happens to parse as JSON
      // must not come back as an object.
      if (req.query.format === 'json') {
        res.json({ name: req.params.file, content });
        return;
      }
      res.type('text/plain; charset=utf-8').send(content);
    } catch (err) {
      res.status(400).json(apiError('agent_doc_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.put('/api/agents/:name/docs/:file', express.text({ type: '*/*', limit: DOC_MAX_BYTES }), (req, res) => {
    const name = docWriteTarget(req, res);
    if (name === null) return;
    const json = req.is('application/json') ? jsonDocBodySchema.safeParse(req.body) : null;
    const text = json ? null : textDocBodySchema.safeParse(req.body);
    if (json ? !json.success : !text?.success) {
      res.status(400).json(apiError('agent_doc_body_invalid', 'body must be the doc text (text/plain) or { "content": string }'));
      return;
    }
    const content = json?.success ? json.data.content : typeof text?.data === 'string' ? text.data : '';
    if (Buffer.byteLength(content, 'utf8') > DOC_MAX_BYTES) {
      res.status(413).json(apiError('agent_doc_too_large', `doc too large (max ${DOC_MAX_BYTES} bytes)`, { max: DOC_MAX_BYTES }));
      return;
    }
    try {
      const info = writeDoc(name, req.params.file, content);
      res.json(info);
    } catch (err) {
      res.status(400).json(apiError('agent_doc_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.delete('/api/agents/:name/docs/:file', (req, res) => {
    const name = docWriteTarget(req, res);
    if (name === null) return;
    try {
      const ok = deleteDoc(name, req.params.file);
      if (!ok) {
        res.status(404).json(apiError('agent_doc_not_found', 'doc not found'));
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json(apiError('agent_doc_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });
}
