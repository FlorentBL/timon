import { AsyncLocalStorage } from 'node:async_hooks';

type Timing = {
  clickId: string;
  action: string;
  queueMs: number;
  cdp: { method: string; atMs: number; ms: number; ok: boolean }[];
};

// Keep overlapping lanes independent. Only identifiers and timings cross this boundary.
const current = new AsyncLocalStorage<{ started: number; timing?: Timing }>();

export function timeBrowserCommand(body: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> {
  const { clickTimingId, action } = body;
  if (process.env.TIMON_BROWSER_CLICK_TIMING !== '1' || typeof clickTimingId !== 'string'
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(clickTimingId)
    || typeof action !== 'string' || !['start', 'laneOpen', 'evaluate', 'input'].includes(action)) return run();
  const timing: Timing = { clickId: clickTimingId, action, queueMs: 0, cdp: [] };
  const started = performance.now();
  return current.run({ started, timing }, async () => {
    let ok = false;
    try {
      const result = await run();
      ok = true;
      return result;
    } finally {
      // Listeners registered while starting a tab may outlive this command.
      current.getStore()!.timing = undefined;
      console.error(JSON.stringify({ ...timing, layer: 'electron', ok, ms: performance.now() - started }));
    }
  });
}

export function noteBrowserQueueExit(): void {
  const context = current.getStore();
  if (context?.timing) context.timing.queueMs = performance.now() - context.started;
}

export function beginBrowserCdp(method: string, type: unknown) {
  const context = current.getStore();
  if (!context?.timing) return;
  const mouse = method === 'Input.dispatchMouseEvent' && (type === 'mouseMoved' || type === 'mousePressed' || type === 'mouseReleased');
  const started = performance.now();
  const span = { method: mouse ? type : method, atMs: started - context.started, ms: 0, ok: false };
  context.timing.cdp.push(span);
  return (ok: boolean) => { span.ms = performance.now() - started; span.ok = ok; };
}
