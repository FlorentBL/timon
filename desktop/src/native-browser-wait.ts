import { randomUUID } from 'node:crypto';
import type { BrowserAccessibility } from './native-browser-accessibility.js';
import { BrowserCommandError } from './native-browser-protocol.js';

type Send = (method: string, params?: Record<string, unknown>, timeout?: number) => Promise<unknown>;
type Pending = { navigate(url: string): void; cancel(): void };
const expired = () => new BrowserCommandError('Timed out waiting for the page condition.', 504);
const cancelled = () => new BrowserCommandError('Browser wait cancelled.', 409);

/** Observations must not hold the command queue that can make their condition true. */
export class BrowserWaits {
  private readonly pending = new Set<Pending>();

  navigate(url: string): void {
    for (const wait of this.pending) wait.navigate(url);
  }

  cancelAll(): void {
    for (const wait of this.pending) wait.cancel();
  }

  async wait(send: Send, ax: BrowserAccessibility, owner: string, url: string,
    body: Record<string, unknown>, signal?: AbortSignal) {
    const { condition, timeout = 10_000, stableMs = 500, uid, selector, text } = body;
    const targeted = ['visible', 'enabled', 'gone', 'upload'].includes(String(condition));
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 60_000
      || typeof stableMs !== 'number' || !Number.isInteger(stableMs) || stableMs < 50 || stableMs > 5000
      || typeof condition !== 'string' || !['url', 'text', 'stable', 'visible', 'enabled', 'gone', 'upload'].includes(condition)
      || (condition === 'url' && (typeof body.url !== 'string' || !body.url))
      || (condition === 'text' && (typeof text !== 'string' || !text))
      || (uid !== undefined && (typeof uid !== 'string' || !/^\d{1,14}$/.test(uid)))
      || (selector !== undefined && (typeof selector !== 'string' || !selector.trim() || selector.length > 1024))
      || (targeted ? !!uid === !!selector : uid !== undefined || selector !== undefined)) {
      throw new BrowserCommandError('Invalid browser wait parameters.');
    }
    if (signal?.aborted) throw cancelled();
    if (this.pending.size >= 8) throw new BrowserCommandError('Too many waits on this tab.', 429);
    const deadline = performance.now() + timeout;
    const id = randomUUID();
    let active = true;
    let context: number | undefined;
    let observing = false;
    let timer: ReturnType<typeof setTimeout>;
    let pending: Pending;
    const lifecycle = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(expired()), timeout);
      pending = {
        cancel: () => reject(cancelled()),
        navigate: next => {
          if (condition !== 'url') reject(new BrowserCommandError('Document changed during wait. Take a new snapshot.', 409));
          else if (next.includes(String(body.url))) resolve();
        },
      };
      this.pending.add(pending);
      signal?.addEventListener('abort', pending.cancel, { once: true });
      if (condition === 'url') pending.navigate(url);
    });
    const observe = async () => {
      const target = await ax.waitTarget(send, owner, uid);
      if (!active) return;
      const world = await send('Page.createIsolatedWorld', { frameId: target.frameId, worldName: 'timon-wait' }) as { executionContextId: number };
      if (!active) return;
      context = world.executionContextId;
      let objectId: string | undefined;
      if (target.backendNodeId) {
        const node = await send('DOM.resolveNode', { backendNodeId: target.backendNodeId, executionContextId: context }) as { object: { objectId: string } };
        objectId = node.object.objectId;
        if (!objectId) throw new BrowserCommandError('Stale wait target.', 409);
      }
      try {
        if (!active) return;
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0) throw expired();
        observing = true;
        const reply = await send('Runtime.callFunctionOn', {
          ...(objectId ? { objectId } : { executionContextId: context }),
          functionDeclaration: observePage, awaitPromise: true, returnByValue: true,
          arguments: [{ value: { id, condition, selector, text, stableMs, remaining, bound: !!objectId } }],
        }, remaining + 1000) as { result?: { value?: string } };
        observing = false;
        if (reply.result?.value === 'timeout') throw expired();
        if (reply.result?.value !== 'ready') throw new BrowserCommandError('Invalid selector or unavailable wait target.', 409);
      } finally {
        if (objectId) void send('Runtime.releaseObject', { objectId }).catch(() => {});
      }
    };
    try {
      await (condition === 'url' ? lifecycle : Promise.race([lifecycle, observe()]));
      if (performance.now() > deadline) throw expired();
      return condition === 'text' ? { found: text } : { ready: condition };
    } catch (error) {
      if (error instanceof BrowserCommandError) throw error;
      throw new BrowserCommandError('Wait target lost. Take a new snapshot.', 409);
    } finally {
      active = false;
      clearTimeout(timer!);
      this.pending.delete(pending!);
      signal?.removeEventListener('abort', pending!.cancel);
      if (observing) void send('Runtime.callFunctionOn', {
        executionContextId: context, functionDeclaration: 'function(id) { globalThis[Symbol.for("timon.waits")]?.get(id)?.("cancel"); }',
        arguments: [{ value: id }],
      }).catch(() => {});
    }
  }
}

// Only the isolated world owns the observers. Arguments cross CDP as data, never as source.
// The local timeout also disconnects them if the host loses its debugger connection.
const observePage = `function({ id, condition, selector, text, stableMs, remaining, bound }) {
  return new Promise(resolve => {
    const waits = globalThis[Symbol.for("timon.waits")] ??= new Map();
    let checkTimer, quietTimer;
    const events = ['change', 'input', 'transitionend', 'animationend', 'load', 'resize'];
    const finish = result => {
      observer.disconnect();
      clearTimeout(deadline);
      clearTimeout(checkTimer);
      clearTimeout(quietTimer);
      for (const event of events) removeEventListener(event, schedule, true);
      waits.delete(id);
      resolve(result);
    };
    const check = () => {
      checkTimer = undefined;
      try {
        if (condition === 'text') {
          if (document.body?.innerText.includes(text)) finish('ready');
          return;
        }
        const element = bound ? this : document.querySelector(selector);
        const visible = element?.isConnected && element.ownerDocument === document &&
          element.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
          !element.closest('[aria-hidden="true"]') && Array.from(element.getClientRects()).some(r => r.width && r.height);
        if (condition === 'gone' ? !visible :
            condition === 'enabled' ? visible && !element.matches(':disabled') && !element.closest('[inert],[aria-disabled="true"]') :
            condition === 'upload' ? visible && complete(element) : visible) finish('ready');
      } catch { finish('invalid'); }
    };
    const complete = el => {
      if (el.closest('[aria-busy="true"]')) return false;
      if (el.matches('progress')) return el.position === 1;
      if (el.matches('[role="progressbar"]')) {
        const max = Number(el.getAttribute('aria-valuemax') ?? 100);
        return max > 0 && Number(el.getAttribute('aria-valuenow')) >= max;
      }
      return el.matches('[aria-busy="false"],[data-upload-state="complete"]');
    };
    function schedule() {
      if (condition === 'stable') {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(() => finish('ready'), stableMs);
      } else if (checkTimer === undefined) checkTimer = setTimeout(check, 40);
    }
    const deadline = setTimeout(() => finish('timeout'), remaining);
    const observer = new MutationObserver(schedule);
    waits.set(id, finish);
    const options = { subtree:true, attributes:true, childList:true, characterData:true };
    observer.observe(document, options);
    if (bound && this.getRootNode() !== document) observer.observe(this.getRootNode(), options);
    for (const event of events) addEventListener(event, schedule, true);
    if (condition === 'stable') schedule();
    else check();
  });
}`;
