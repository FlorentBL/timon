/**
 * Uninstalling a plugin from the app: what the daemon's
 * `/api/plugins/-/uninstall…` routes answer, and the calls the page makes
 * through the Next proxy (`/api/ui/plugin-uninstall…`).
 *
 * Two steps: `previewPluginUninstall` lists what would go, the person confirms
 * on `pluginUninstallConfirmation`, `uninstallPlugin` sends the preview back.
 * The daemon decides everything, who may and what stays.
 */
import { apiErrorMessage, parseApiError } from '@/lib/api-error';
import { t } from '@/lib/i18n';
import type { PluginPublic } from '@/lib/plugin-gallery';

const BASE = '/api/ui/plugin-uninstall';

export type PluginUninstallPreview = {
  id: string;
  pkg: string;
  label: string | null;
  /** The plugins a bundle takes with it. */
  children: Array<{ id: string; label: string | null }>;
  dataKept: true;
};

export type PluginUninstallOutcome = {
  ok: true;
  id: string;
  pkg: string;
  /** Ids of the bundle's children that went with it. */
  children: string[];
  dataKept: true;
  revoked: {
    webhooks: string[];
    httpHosts: string[];
    secretGrants: string[];
    spawnApprovals: string[];
    kanbanProjects: string[];
    connections: string[];
    mcpServers: string[];
    accountLinks: string[];
    googleGrants: string[];
    autoUpdates: string[];
  };
  /** Ids whose connections or account links could not be reached: they may still stand. */
  failed: { connections: string[]; accountLinks: string[] };
  kept: { agents: string[]; pipelines: string[] };
  switchedOff: { routines: string[]; triggers: string[] };
};

/** `code` is the daemon's (`plugin_uninstall_required`…), `''` when it sent none. */
export class PluginUninstallError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'PluginUninstallError';
  }
}

/** A Timon module and a plugin shipped with Timon can only be turned off. */
export function canUninstallPlugin(plugin: Pick<PluginPublic, 'source' | 'builtin'>): boolean {
  return plugin.source === 'third-party' && !plugin.builtin;
}

function errorOf(status: number, body: unknown): PluginUninstallError {
  const code = parseApiError(body)?.code ?? '';
  if (status === 401) return new PluginUninstallError(status, code, t('pluginsPage.uninstall.unauthenticated'));
  if (status === 403 && code !== 'plugin_composition_fixed') return new PluginUninstallError(status, code, t('pluginsPage.uninstall.forbidden'));
  return new PluginUninstallError(status, code, apiErrorMessage(body, { status }));
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => { throw new PluginUninstallError(0, '', t('apiErrors.plugin_uninstall_failed')); });
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) throw errorOf(response.status, json);
  return json as T;
}

/** `id` is the gallery's: a manifest id, or the npm name of a refused package. */
export function previewPluginUninstall(id: string): Promise<PluginUninstallPreview> {
  return post('/preview', { id });
}

/** Confirms what the preview listed; `plugin_uninstall_changed` when that is no longer what would go. */
export function uninstallPlugin(preview: Pick<PluginUninstallPreview, 'id' | 'children'>): Promise<PluginUninstallOutcome> {
  return post('', { id: preview.id, confirm: true, children: preview.children.map((child) => child.id) });
}

/** The words of the confirmation: what goes, what is withdrawn, what stays. */
export function pluginUninstallConfirmation(preview: PluginUninstallPreview): { title: string; lines: string[]; confirm: string } {
  const names = preview.children.map((child) => child.label ?? child.id).join(', ');
  return {
    title: t('pluginsPage.uninstall.title', { name: preview.label ?? preview.id }),
    lines: [
      ...(preview.children.length ? [t('pluginsPage.uninstall.children', { count: preview.children.length, names })] : []),
      t('pluginsPage.uninstall.kept'),
      t('pluginsPage.uninstall.withdrawn'),
      t('pluginsPage.uninstall.left'),
    ],
    confirm: t('pluginsPage.uninstall.action'),
  };
}

/** What to tell the person when the plugin left but some access could not be withdrawn. */
export function pluginUninstallWarning(outcome: Pick<PluginUninstallOutcome, 'failed'>): string | null {
  const ids = [...new Set([...outcome.failed.connections, ...outcome.failed.accountLinks])];
  return ids.length ? t('pluginsPage.uninstall.stillAllowed', { names: ids.join(', ') }) : null;
}
