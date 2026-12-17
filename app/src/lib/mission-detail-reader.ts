/** One reader per open detail panel. Only the detail response has the events.
 * A list refresh while reading requests at most one follow-up. */
type Detail = {
  id: string;
  events: Array<{ timestamp: number; type: string; payload?: unknown }>;
  parent_mission_id?: string | null;
  parent_agent?: string | null;
  task_id?: string | null;
  routine_id?: string | null;
  children?: Array<{ id: string; agent_name: string; status: string; started_at: number }>;
};

export function createMissionDetailReader(
  id: string,
  publish: (result: Detail | null) => void,
  { read = fetch, hidden = () => document.hidden, timeoutMs = 60_000 }:
    { read?: typeof fetch; hidden?: () => boolean; timeoutMs?: number } = {},
): { refresh(): void; dispose(): void } {
  let disposed = false;
  let queued = false;
  let active: AbortController | null = null;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  async function load(controller: AbortController): Promise<void> {
    const { signal } = controller;
    try {
      const response = await read('/api/ui/missions/' + encodeURIComponent(id), { cache: 'no-store', signal });
      if (disposed || signal.aborted) return;
      if (!response.ok) {
        if ([401, 403, 404, 410].includes(response.status)) publish(null);
        return;
      }
      const result = await response.json() as Detail | null;
      if (disposed || signal.aborted) return;
      if (!result || result.id !== id || !Array.isArray(result.events)) return;
      publish(result);
    } catch {
      // Keep the last successful paint for transient errors, as before.
    } finally {
      if (timeout !== null) clearTimeout(timeout);
      timeout = null;
      active = null;
      if (queued) { queued = false; refresh(); }
    }
  }
  function refresh(): void {
    if (disposed || hidden()) return;
    if (active) { queued = true; return; }
    const controller = new AbortController();
    active = controller;
    timeout = setTimeout(() => controller.abort(), timeoutMs);
    void load(controller);
  }
  return {
    refresh,
    dispose() {
      disposed = true;
      queued = false;
      if (timeout !== null) clearTimeout(timeout);
      active?.abort();
    },
  };
}
