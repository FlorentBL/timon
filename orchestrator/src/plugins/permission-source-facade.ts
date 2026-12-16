/**
 * `ctx.permissionSource` (API 15, sensitive permission
 * `accounts:permissions-source`): a signed plugin answers which rights an account
 * holds. See `users/permission-source.ts` for how the core uses the answer.
 * API 31 adds `explain` / `explainAll`: the core's evaluator, explained.
 */
import { z } from 'zod';
import { PermissionSourceHeldError, registerPermissionSource } from '../users/permission-source.js';
import { permissionCatalog } from '../users/permission-catalog.js';
import { explainGrants, explainGrantsAll, isPermissionRequest } from '../users/permissions.js';
import { currentGallery } from './runtime.js';
import type {
  PluginPermissionCatalog,
  PluginPermissionExplanation,
  PluginPermissionSource,
  PluginPermissionSourceHandle,
} from './sdk-contract/accounts.js';

export class PermissionSourceError extends Error {
  constructor(public readonly code: 'not_trusted' | 'held' | 'invalid', message: string) {
    super(message);
    this.name = 'PermissionSourceError';
  }
}

export function createPermissionSourceFacade(opts: {
  pluginId: string;
  assertPermission: () => void;
  /** Signed or shipped with the product: rights never come from an unsigned plugin. */
  trusted: boolean;
  onUnload: (fn: () => void) => void;
}): PluginPermissionSource {
  let release: (() => void) | null = null;
  opts.onUnload(() => { release?.(); release = null; });
  return {
    register(fn: (userId: string) => readonly string[]): PluginPermissionSourceHandle {
      enter();
      if (typeof fn !== 'function') throw new PermissionSourceError('invalid', 'the source is a function of an account id');
      let handle;
      try {
        handle = registerPermissionSource(opts.pluginId, fn);
      } catch (err) {
        if (err instanceof PermissionSourceHeldError) throw new PermissionSourceError('held', err.message);
        throw err;
      }
      release = handle.release;
      return { invalidate: (userId?: string) => handle.invalidate(userId) };
    },
    catalog(): PluginPermissionCatalog {
      enter();
      // The catalogue lists the checks the core runs: it stays in the core,
      // and the source that grants rights reads it from here.
      return permissionCatalog(currentGallery());
    },
    // Pure: the plugin passes the list it already holds for an account, so
    // nothing here reads another account's rights or the database.
    explain(grants: readonly string[], request: string): PluginPermissionExplanation {
      enter();
      return explainGrants(parse(GRANTS, grants, 'grants'), parse(REQUEST, request, 'request'));
    },
    explainAll(grants: readonly string[], requests: readonly string[]): PluginPermissionExplanation[] {
      enter();
      return explainGrantsAll(parse(GRANTS, grants, 'grants'), parse(REQUESTS, requests, 'requests'));
    },
  };

  function enter(): void {
    opts.assertPermission();
    if (!opts.trusted) throw new PermissionSourceError('not_trusted', `plugin \`${opts.pluginId}\` is not signed: it cannot provide rights`);
  }
}

// Bounds keep a synchronous call from holding the daemon's event loop. A
// grant over 200 characters could never be a right (`isPermissionString`),
// so refusing it loses no answer the evaluator would give.
const GRANTS = z.array(z.string().max(200)).max(5000);
const REQUEST = z.string().refine(isPermissionRequest, 'not a right');
const REQUESTS = z.array(REQUEST).max(1000);

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue && issue.path.length > 0 ? `${what}[${issue.path.join('.')}]` : what;
  throw new PermissionSourceError('invalid', `${where}: ${issue?.message ?? 'invalid'}`);
}
