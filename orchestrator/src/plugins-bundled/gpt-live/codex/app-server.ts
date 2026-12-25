/**
 * One `codex app-server` process, spoken to in JSON-RPC: one JSON message per
 * line on stdio. Only what a voice call needs: requests with a deadline,
 * notifications, and a refusal for everything the server asks of its client
 * (an approval, a tool call, a question): this client does no work.
 */
import type { ChildProcess } from 'node:child_process';
import { z } from 'zod';
import { stopProcessGroup } from '../../../host/kill-tree.js';

const Message = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().max(200).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

/** An SDP answer is a few kilobytes: a line past this is not a message we want. */
const MAX_LINE_CHARS = 4 * 1024 * 1024;
const KILL_AFTER_MS = 2_000;

export class RpcError extends Error {
  constructor(readonly rpcCode: number | null, message: string) {
    super(message);
    this.name = 'RpcError';
  }
}

export type AppServerHandlers = {
  notification: (method: string, params: unknown) => void;
  /** The process is gone, whoever ended it. */
  exit: () => void;
};

type Pending = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class AppServer {
  private buffer = '';
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private gone = false;
  private closing = false;
  private killTimer: ReturnType<typeof setTimeout> | null = null;
  /** Resolves once the process has ended. */
  readonly exited: Promise<void>;
  private markExited: () => void = () => {};

  constructor(private readonly child: ChildProcess, private readonly handlers: AppServerHandlers) {
    this.exited = new Promise((resolve) => { this.markExited = resolve; });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.read(chunk));
    // Drained and dropped: what the CLI logs there may quote what was said.
    child.stderr?.resume();
    // A process that died between two writes raises EPIPE on its stdin: an
    // unhandled stream error would take the daemon down with it.
    child.stdin?.on('error', () => {});
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
    child.on('error', () => this.end());
    child.on('exit', () => this.end());
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.gone || this.closing) return Promise.reject(new RpcError(null, 'the app-server is gone'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError(null, `${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  notify(method: string): void {
    this.write({ method });
  }

  /** Ends the process and what it started. Safe to call twice. */
  close(): void {
    if (this.gone || this.closing) return;
    this.closing = true;
    this.failPending();
    this.child.stdin?.end();
    stopProcessGroup(this.child, 'SIGTERM');
    this.killTimer = setTimeout(() => stopProcessGroup(this.child, 'SIGKILL'), KILL_AFTER_MS);
    this.killTimer.unref();
  }

  private write(message: Record<string, unknown>): void {
    const stdin = this.child.stdin;
    if (this.gone || !stdin || !stdin.writable) return;
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    for (let at = this.buffer.indexOf('\n'); at >= 0; at = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      this.receive(line);
    }
    if (this.buffer.length > MAX_LINE_CHARS) {
      this.buffer = '';
      this.close();
    }
  }

  private receive(line: string): void {
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { return; }
    const parsed = Message.safeParse(raw);
    if (!parsed.success) return;
    const { id, method, params, result, error } = parsed.data;
    if (method !== undefined) {
      if (id === undefined) this.handlers.notification(method, params);
      else this.write({ id, error: { code: -32601, message: 'this client does not serve requests' } });
      return;
    }
    if (typeof id !== 'number') return;
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    clearTimeout(waiting.timer);
    if (error) waiting.reject(new RpcError(error.code, error.message));
    else waiting.resolve(result);
  }

  private failPending(): void {
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new RpcError(null, 'the app-server is gone'));
    }
    this.pending.clear();
  }

  private end(): void {
    if (this.gone) return;
    this.gone = true;
    if (this.killTimer) clearTimeout(this.killTimer);
    this.failPending();
    this.handlers.exit();
    this.markExited();
  }
}
