/**
 * Read side and rule removal of Timon's memory, shared by the HTTP routes, the
 * CLI / MCP tools that call them, and `ctx.memory` (`plugins/memory-facade.ts`).
 * Extracted verbatim from `plugins-bundled/memory/routes.ts`.
 */
import { dbApi, type DbViewer, type MemoryRuleRow } from './db.js';
import { emitMemoryRuleEvent, type PluginMemoryActor } from './memory-rule-events.js';
import { deleteMemoryRuleAndFence, reviseMemoryRule } from './memory-session-fence.js';
import { listProjects } from './projects.js';
import { settingNum } from './settings.js';
import { scopedDb } from './users/scoped-db.js';
import { placeVisibility, type SharedPlace } from './users/agent-access.js';
import type { MemoryOverview, MemorySearchResult } from './plugins/sdk-contract/memory.js';
export type { MemoryOverview, MemorySearchResult } from './plugins/sdk-contract/memory.js';

/* Cross-cutting search through ALL of memory (DB) — serves as a "pull" tool for a
   supervisor (_main via `timon memory search`). Rules via FTS5 + learnings via
   LIKE, deduplicated. */
const SEARCH_SNIPPET = 240;

/** A test a row naming a project or an agent must pass to be shown. */
type PlaceTest = (place: SharedPlace) => boolean;

function both(a: PlaceTest | null, b: PlaceTest | null): PlaceTest | null {
  if (a === null) return b;
  if (b === null) return a;
  return (place) => a(place) && b(place);
}

function visibleCounts(sees: PlaceTest | null): { learnings: number; pitfalls: number; rules: number } {
  if (sees === null) return dbApi.memoryCounts();
  const out = { learnings: 0, pitfalls: 0, rules: 0 };
  for (const g of dbApi.memoryCountsByPlace()) {
    if (!sees({ project: g.project, agent: g.agent })) continue;
    if (g.kind === 'rule') out.rules += g.n;
    else { out.learnings += g.n; if (g.kind === 'pitfall') out.pitfalls += g.n; }
  }
  return out;
}

export function memoryOverview(viewer: DbViewer | null, team: PlaceTest | null = null): MemoryOverview {
  // Project sharing: a proposal about a project the viewer may not see, or
  // about one of its agents, is not shown, nor that project counted. `team`
  // is a mission's boundary: a proposal about an agent of another team goes too.
  const sees = both(placeVisibility(viewer), team);
  const pending = scopedDb(viewer).listPendingProposals().filter((p) => sees === null || sees(p));
  const projects = sees === null ? listProjects() : listProjects().filter((slug) => sees({ project: slug }));
  // `hash` = stringified id → keeps the contract of the accept/reject route
  // (the UI POSTing to /proposals/:hash keeps working unchanged).
  const proposals = pending.map((p) => ({
    id: p.id, hash: String(p.id), slug: p.project, scope: p.scope,
    kind: p.kind, text: p.text, rationale: p.rationale, count: p.cluster_size,
    ts: new Date(p.created_at).toISOString(),
  }));
  // The counters follow the same line: a caller held to some projects or one
  // team counts only the rows it could list, not the install's.
  const c = visibleCounts(sees);
  return {
    counts: { facts: c.learnings, pitfalls: c.pitfalls, rules: c.rules, pending: pending.length, projects: projects.length },
    proposals,
  };
}

/**
 * `onlySource` restricts the hits to the rules carrying that `source` (a
 * plugin's own). `viewer` bounds them by project sharing: a hit about a
 * project it may not see, or one of its agents, is left out. `team` is a
 * mission's team boundary: a hit about an agent of another team is left out too.
 */
export function searchMemoryHits(rawQuery: string, onlySource?: string, viewer: DbViewer | null = null, team: PlaceTest | null = null): MemorySearchResult {
  const q = String(rawQuery ?? '').trim();
  if (!q) return { q: '', count: 0, hits: [] };
  const sees = both(placeVisibility(viewer), team);
  const hits = dbApi.searchMemory(q, settingNum('TIMON_MEMORY_SEARCH_CAP'), onlySource)
    .filter((h) => sees === null || sees(h));
  const out = hits.map((h) => ({
    scope: h.scope, id: h.id, file: h.file, kind: h.kind,
    text: h.text.length > SEARCH_SNIPPET ? h.text.slice(0, SEARCH_SNIPPET) + '…' : h.text,
  }));
  return { q, count: out.length, truncated: out.length >= settingNum('TIMON_MEMORY_SEARCH_CAP'), hits: out };
}

/**
 * Deletes a rule, audits it, and fences the sessions of the agents it may have
 * reached (`memory-session-fence.ts`): `freshConversation` names them, their
 * next mission does not resume a session that still holds the rule.
 * `undefined` when the rule does not exist.
 */
export function removeMemoryRule(
  id: number,
  actor: PluginMemoryActor = { kind: 'manual', id: null },
): { rule: MemoryRuleRow; freshConversation: string[] } | undefined {
  const removed = deleteMemoryRuleAndFence(id);
  if (!removed) return undefined;
  const cur = removed.rule;
  dbApi.logMemoryAudit({
    scope: cur.scope, project: cur.project, agent: cur.agent,
    // No text: the journal records that the rule went, not what it said.
    action: 'manual_delete', ruleId: id, candidateText: null,
  });
  emitMemoryRuleEvent('memory_rule_removed', cur, actor);
  return removed;
}

/** `removeMemoryRule` for the callers that only need the deleted row. */
export function deleteMemoryRule(id: number, actor: PluginMemoryActor = { kind: 'manual', id: null }): MemoryRuleRow | undefined {
  return removeMemoryRule(id, actor)?.rule;
}

/**
 * Manual edit of a rule. An edit that takes something away from the agents
 * (text, audience, deactivation) fences the agents the OLD rule reached, as a
 * deletion does; `freshConversation` names them. `undefined` when the rule
 * does not exist.
 */
export function editMemoryRule(
  id: number,
  patch: Parameters<typeof dbApi.updateRule>[1],
): { rule: MemoryRuleRow; freshConversation: string[] } | undefined {
  return reviseMemoryRule(id, patch);
}
