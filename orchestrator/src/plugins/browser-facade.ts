/**
 * `ctx.browser`: the per-project browsers of the removed container engine.
 *
 * That engine (one Chromium container per project behind Traefik) is gone
 * (GH #127): there is no project browser left to list, start or stop. The
 * contract stays so a plugin built against it keeps loading; `list` and
 * `status` find nothing, `stop` has nothing to stop and `start` answers
 * `unavailable`. The built-in browser agents use is the native one, reached
 * through browser profiles, never through this facade.
 */
import { PluginAdminError, type AdminCallerScope } from './admin-support.js';

import type { PluginBrowserSession } from './sdk-contract/browser.js';
export type { PluginBrowserSession } from './sdk-contract/browser.js';

export type ScopedBrowser = {
  list(): PluginBrowserSession[];
  /** Always `undefined`: no project has a browser of its own any more. */
  status(project: string): PluginBrowserSession | undefined;
  /** Always refused with `unavailable`. */
  start(project: string): Promise<PluginBrowserSession>;
  stop(project: string): Promise<PluginBrowserSession | undefined>;
};

const REMOVED = 'project browsers were removed with the container browser engine; the built-in browser is reached through browser profiles';

export function browserFor(_scope: AdminCallerScope): ScopedBrowser {
  const slug = (project: unknown): string => {
    if (typeof project !== 'string' || project === '' || project.length > 200) {
      throw new PluginAdminError('invalid', 'a project slug is required');
    }
    return project;
  };
  return {
    list: () => [],
    status(project) {
      slug(project);
      return undefined;
    },
    async start(project) {
      slug(project);
      throw new PluginAdminError('unavailable', REMOVED);
    },
    async stop(project) {
      slug(project);
      return undefined;
    },
  };
}
