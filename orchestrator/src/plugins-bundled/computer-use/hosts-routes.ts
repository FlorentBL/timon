import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { hostname } from 'node:os';
import { API_ERROR_CODE, apiError } from '../../api-error.js';
import { isPersonAuth, requireAuth } from '../../users/identity.js';
import { announceHost, completeCommand, HOST_POLL_MAX_S, listHosts, nextCommand } from './hosts.js';

// What a host's daemon sends is network input: every field is bounded.
const helloSchema = z.object({
  name: z.string().trim().min(1).max(64),
  platform: z.string().trim().min(1).max(32),
  // The desktop's own `status` answer, kept as it came; only its size is bounded.
  status: z.record(z.string(), z.unknown()).refine((value) => JSON.stringify(value).length <= 8192, 'status is too large'),
  // The agents whose request waits for the host's person; a host that predates it sends none.
  pending: z.array(z.string().max(200)).max(50).optional(),
}).strict();

const resultSchema = z.discriminatedUnion('ok', [
  z.object({ id: z.string().uuid(), ok: z.literal(true), result: z.unknown() }).strict(),
  z.object({
    id: z.string().uuid(), ok: z.literal(false),
    status: z.number().int().min(400).max(599),
    code: z.string().max(80).regex(API_ERROR_CODE),
    message: z.string().max(2000),
    // The host's refusals name the agent and the machine (`computer_remote_not_allowed`): without room for them here the
    // answer was refused and the agent only saw a timeout.
    params: z.record(z.string().max(64), z.union([z.string().max(200), z.number()])).refine((value) => Object.keys(value).length <= 8, 'too many params').optional(),
  }).strict(),
]);

/** The channel's calls come from the host's paired device and from nothing else. */
function requireDevice(req: Request, res: Response): string | null {
  if (!requireAuth(req, res)) return null;
  res.setHeader('Cache-Control', 'no-store');
  if (req.auth?.kind !== 'device' || !req.auth.deviceId) {
    res.status(403).json(apiError('computer_host_device_required', 'This channel is reserved to a paired device: a host\'s daemon calls it with its device token.'));
    return null;
  }
  return req.auth.deviceId;
}

/** Registered before `/api/computer/:command`. */
export function registerComputerHostRoutes(app: Router): void {
  app.post('/api/computer/hosts/hello', (req: Request, res: Response) => {
    const deviceId = requireDevice(req, res);
    if (!deviceId) return;
    const parsed = helloSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('computer_host_payload_invalid', 'Expected a name, a platform and the desktop status.')); return; }
    const host = announceHost({ id: deviceId, ownerUserId: req.auth?.user?.id ?? null, ...parsed.data });
    if (!host) { res.status(429).json(apiError('computer_host_registry_full', 'Too many hosts are announced to this daemon.')); return; }
    res.json({ ok: true });
  });

  app.get('/api/computer/hosts/next', async (req: Request, res: Response) => {
    const deviceId = requireDevice(req, res);
    if (!deviceId) return;
    const wait = Number(req.query.wait ?? HOST_POLL_MAX_S);
    let cancel: (() => void) | null = null;
    // An unknown host has not said hello yet: nothing can be waiting for it.
    res.on('close', () => cancel?.());
    const command = await nextCommand(deviceId, Number.isFinite(wait) ? wait : HOST_POLL_MAX_S, (fn) => { cancel = fn; });
    if (res.destroyed || res.writableEnded) return;
    if (!command) { res.status(204).end(); return; }
    res.json(command);
  });

  app.post('/api/computer/hosts/result', (req: Request, res: Response) => {
    const deviceId = requireDevice(req, res);
    if (!deviceId) return;
    const parsed = resultSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('computer_host_payload_invalid', 'Expected an id and either ok with a result, or not ok with a status, a code and a message.')); return; }
    const { id, ...outcome } = parsed.data;
    const accepted = completeCommand(deviceId, id, outcome.ok ? { ok: true, result: outcome.result } : { ok: false, status: outcome.status, code: outcome.code, message: outcome.message, ...(outcome.params ? { params: outcome.params } : {}) });
    if (!accepted) { res.status(404).json(apiError('computer_host_command_unknown', 'No command is waiting for this answer: it is unknown, already answered or expired.')); return; }
    res.json({ ok: true });
  });

  // For the interface: people only. A mission token, the daemon token and an anonymous caller get nothing.
  app.get('/api/computer/hosts', (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    res.setHeader('Cache-Control', 'no-store');
    if (!isPersonAuth(req.auth)) { res.status(403).json(apiError('computer_hosts_people_only', 'The list of hosts is reserved to people.')); return; }
    // `thisMachine` lets the interface say which computer the daemon runs on when its desktop is absent.
    res.json({ ok: true, thisMachine: hostname(), hosts: listHosts({ userId: req.auth.user?.id ?? null, isSuperadmin: req.auth.isSuperadmin }) });
  });
}
