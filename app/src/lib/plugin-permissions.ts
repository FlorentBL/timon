/**
 * A plugin's permissions in plain words, for the consent sheet of a catalog
 * install (CDC F-INST-2): one sentence per family of permissions
 * (`missions:read` and `missions:spawn` both read "Start, read or steer agent
 * missions"), and a sentence of their own for the few whose reach differs
 * from the rest of their family (reaching the internet, opening a page to
 * anyone, running a program). The raw ids stay attached to each line, for the
 * reader who wants them.
 *
 * The sensitive ones come first, flagged: the daemon names them
 * (`SENSITIVE_PLUGIN_PERMISSIONS`), the browser keeps no list of its own.
 */

import { t } from './i18n';

/** Permissions said apart from their family: what they open is not what the family does. */
const OWN_LINE: Readonly<Record<string, string>> = {
  'http:outbound': 'httpOutbound',
  'http:public': 'httpPublic',
  'http:public-images': 'httpPublicImages',
  'host:exec': 'hostExec',
  'mcp:issue': 'mcpIssue',
  'mcp:attach': 'mcpAttach',
  'accounts:act-for': 'accountsActFor',
  'projects:membership-source': 'membershipSource',
};

/** A family, by the first segment of the permission. Anything else keeps its raw id. */
const FAMILIES: Readonly<Record<string, string>> = {
  missions: 'missions', kanban: 'kanban', todos: 'todos', triggers: 'triggers', routines: 'routines',
  'kanban-pipelines': 'kanbanPipelines', approvals: 'approvals',
  pipelines: 'pipelines', notify: 'notify', storage: 'storage', settings: 'settings', secrets: 'secrets',
  accounts: 'accounts', plugins: 'plugins', system: 'system', backup: 'backup', browser: 'browser',
  docs: 'docs', license: 'license', users: 'users', events: 'events', realtime: 'realtime', usage: 'usage',
  backends: 'backends', workflows: 'workflows', transports: 'transports', connections: 'connections',
  webhooks: 'webhooks', agents: 'agents', messages: 'messages', skills: 'skills', 'mcp-servers': 'mcpServers',
  'ui-documents': 'uiDocuments', questions: 'questions', notifications: 'notifications', memory: 'memory',
  projects: 'projects', series: 'series', worktrees: 'worktrees', layout: 'layout', chat: 'chat',
  onboarding: 'onboarding', dictation: 'dictation', forge: 'forge', google: 'google',
};

export type PermissionLine = {
  /** i18n key of the sentence; `null` for a permission this client does not know (shown by its id). */
  key: string | null;
  permissions: string[];
  sensitive: boolean;
};

export function permissionLineKey(permission: string): string | null {
  const own = OWN_LINE[permission];
  if (own) return `pluginsPage.catalog.permission.${own}`;
  const family = FAMILIES[permission.split(':')[0] ?? ''];
  return family ? `pluginsPage.catalog.permission.${family}` : null;
}

/**
 * The same sentences as running text, for a notice that names permissions.
 * Semicolons: several sentences hold commas of their own.
 */
export function permissionWords(permissions: readonly string[]): string {
  return plainPermissionLines(permissions).map((line) => (line.key ? t(line.key) : line.permissions.join(', '))).join('; ');
}

/** One line per sentence, sensitive lines first, otherwise in the order the plugin lists them. */
export function plainPermissionLines(permissions: readonly string[], sensitive: readonly string[] = []): PermissionLine[] {
  const flagged = new Set(sensitive);
  const lines: PermissionLine[] = [];
  const byKey = new Map<string, PermissionLine>();
  for (const permission of new Set(permissions)) {
    const key = permissionLineKey(permission);
    const existing = key ? byKey.get(key) : undefined;
    if (existing) {
      existing.permissions.push(permission);
      existing.sensitive ||= flagged.has(permission);
      continue;
    }
    const line: PermissionLine = { key, permissions: [permission], sensitive: flagged.has(permission) };
    if (key) byKey.set(key, line);
    lines.push(line);
  }
  return [...lines.filter((line) => line.sensitive), ...lines.filter((line) => !line.sensitive)];
}
