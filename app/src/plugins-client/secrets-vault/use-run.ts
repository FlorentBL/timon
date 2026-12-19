'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { refreshBackendCatalog } from '@/lib/backends';

/**
 * One gesture of the page: busy while it runs, its failure toasted, and the
 * page reloaded after it so the screen shows what the daemon now holds. A key
 * or a condition decides which backends a picker may offer, hence the catalog
 * refresh.
 */
export function useRun(reload: () => Promise<void>): {
  busy: boolean;
  run: (action: () => Promise<unknown>, done?: string) => Promise<boolean>;
} {
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<unknown>, done?: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      refreshBackendCatalog();
      await reload();
      if (done) toast.success(done);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}
