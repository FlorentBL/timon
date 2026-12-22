/**
 * Which scopes a tool of Google's MCP servers needs, and which tools Timon
 * never serves (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §1, fact 2).
 *
 * No tool states the scope it checks, and Google documents scopes per server
 * only. A tool therefore needs every scope of its level, the lower levels'
 * included (`serviceScopes`): the table the agents' levels already use, so a
 * plugin and an agent at the same scopes reach the same tools. A tool missing
 * from the table (Google adds one, or a Gmail label tool whose name is not
 * listed here) needs the service's highest level for a call by a plugin: never
 * more reach than an account that granted everything. A mission does not see
 * it at all (`toolsHiddenAtLevel`).
 */
import { GOOGLE_LEVELS, GOOGLE_SERVICES, serviceScopes, type GoogleLevel, type GoogleService } from './scopes.js';

const AUTH = 'https://www.googleapis.com/auth/';

/** Google's short form (`gmail.readonly`) of a scope URL, or null for another scope. */
export function shortScope(scope: string): string | null {
  return scope.startsWith(AUTH) ? scope.slice(AUTH.length) : null;
}

/** The scope URL of a short form. */
export function fullScope(short: string): string {
  return `${AUTH}${short}`;
}

type ToolLevel = Exclude<GoogleLevel, 'none'>;
type ToolEntry = { level: ToolLevel; v1Only?: true };

/** Tools by level, as `tools/list` answered on 04/12/2026; `v1Only` marks those `/mcp/v1self` lacks. */
const TOOLS: Record<GoogleService, Readonly<Record<string, ToolEntry>>> = {
  gmail: {
    search_threads: { level: 'read' },
    get_thread: { level: 'read' },
    get_message: { level: 'read' },
    list_labels: { level: 'read' },
    list_drafts: { level: 'read' },
    get_draft: { level: 'read' },
    list_filters: { level: 'read' },
    create_draft: { level: 'draft' },
    update_draft: { level: 'draft' },
    send_message: { level: 'draft', v1Only: true },
    reply: { level: 'draft', v1Only: true },
    forward: { level: 'draft', v1Only: true },
    create_label: { level: 'organize' },
    update_label: { level: 'organize' },
    apply_sensitive_thread_label: { level: 'organize', v1Only: true },
    apply_sensitive_message_label: { level: 'organize', v1Only: true },
  },
  calendar: {
    list_events: { level: 'read' },
    get_event: { level: 'read' },
    search_events: { level: 'read' },
    list_calendars: { level: 'read' },
    suggest_time: { level: 'read' },
    create_event: { level: 'draft' },
    update_event: { level: 'draft' },
    delete_event: { level: 'draft', v1Only: true },
    respond_to_event: { level: 'draft' },
  },
  drive: {
    search_files: { level: 'read' },
    read_file_content: { level: 'read' },
    download_file_content: { level: 'read' },
    get_file_metadata: { level: 'read' },
    get_file_permissions: { level: 'read' },
    list_file_revisions: { level: 'read' },
    list_recent_files: { level: 'read' },
    list_shared_drives: { level: 'read', v1Only: true },
    get_shared_drive_metadata: { level: 'read' },
    create_file: { level: 'draft' },
    copy_file: { level: 'draft' },
    update_file: { level: 'draft' },
    upload_file_revision: { level: 'draft', v1Only: true },
    trash_file: { level: 'draft' },
    share_file: { level: 'draft', v1Only: true },
    request_access: { level: 'draft', v1Only: true },
  },
};

/**
 * Tools no scope Timon asks for can serve: `create_filter` needs
 * `gmail.settings.basic`, Drive's comment tools need `drive`. Refused before
 * Google is called, so a plugin learns why instead of a permission error.
 */
const NEVER_SERVED: Record<GoogleService, ReadonlySet<string>> = {
  gmail: new Set(['create_filter']),
  calendar: new Set(),
  drive: new Set(['add_comment_reply', 'resolve_comment_thread']),
};

/** Tools of `seen` that neither the table nor the never-served list names: Google added them. */
export function unknownTools(service: GoogleService, seen: readonly string[]): string[] {
  return seen.filter((tool) => !Object.hasOwn(TOOLS[service], tool) && !NEVER_SERVED[service].has(tool));
}

/**
 * The tools of `service` a mission must not see at `level`: those never served,
 * those whose level is above it, and those of `seen` (what a mission ever saw
 * on the server) the table lacks: no scope is known to serve a tool Google
 * added, so it is hidden until the table says what it needs. A tool Google
 * adds is named only once a mission has seen it: it stays visible to that
 * first one.
 */
export function toolsHiddenAtLevel(service: GoogleService, level: GoogleLevel, seen: readonly string[] = []): string[] {
  const rank = (l: GoogleLevel): number => GOOGLE_LEVELS.indexOf(l);
  const hidden = new Set(NEVER_SERVED[service]);
  for (const [tool, entry] of Object.entries(TOOLS[service])) {
    if (rank(entry.level) > rank(level)) hidden.add(tool);
  }
  for (const tool of unknownTools(service, seen)) hidden.add(tool);
  return [...hidden].sort();
}

/** A tool name as Google spells them: never a path, a URL or a blank. */
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export type ToolNeeds =
  | { ok: true; scopes: string[]; level: ToolLevel; known: boolean }
  | { ok: false; reason: 'invalid' | 'never_served' | 'v1_only' };

/** What calling `tool` of `service` on `endpoint` needs, as full scope URLs. */
export function toolNeeds(service: GoogleService, tool: string, endpoint: 'v1' | 'v1self'): ToolNeeds {
  if (!GOOGLE_SERVICES.includes(service) || !TOOL_NAME.test(tool)) return { ok: false, reason: 'invalid' };
  if (NEVER_SERVED[service].has(tool)) return { ok: false, reason: 'never_served' };
  const entry = Object.hasOwn(TOOLS[service], tool) ? TOOLS[service][tool] : undefined;
  if (entry?.v1Only && endpoint === 'v1self') return { ok: false, reason: 'v1_only' };
  const level: ToolLevel = entry?.level ?? 'organize';
  return { ok: true, scopes: serviceScopes(service, level), level, known: entry !== undefined };
}
