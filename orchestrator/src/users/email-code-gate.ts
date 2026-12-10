/**
 * The limit on the session of an invited person who has not confirmed their
 * address yet (`docs/EMAIL-CODES.md`, "Accepting an invitation").
 *
 * The first account proves its address before it exists: `POST /api/auth/setup`
 * takes the mailed code. An invitation is accepted by the plugin that serves
 * the accounts, which opens the session itself (`ctx.accountProvider.openSession`).
 * The core cannot hold that call back, so it limits what the session reaches
 * instead: until the code is in, the account only reads who it is, asks for a
 * code, confirms it, or signs out. The limit lives on the account
 * (`users.email_code_required`), so a reload or a new sign-in keeps it.
 */
import type { Request, Response } from 'express';
import { dbApi } from '../db.js';
import { apiError } from '../api-error.js';

/** The routes a limited session reaches: enough to confirm the address, or to leave. */
const ALLOWED: readonly { method: string; path: RegExp }[] = [
  { method: 'GET', path: /^\/api\/auth\/me$/ },
  { method: 'GET', path: /^\/api\/auth\/theme$/ },
  { method: 'GET', path: /^\/api\/auth\/account-provider$/ },
  { method: 'POST', path: /^\/api\/auth\/logout$/ },
  { method: 'POST', path: /^\/api\/auth\/email-verification(?:\/resend|\/confirm)?$/ },
];

export const EMAIL_CODE_REQUIRED_MESSAGE = 'confirm your email address with the code it received first';

/** Whether this account's sessions are limited to confirming its address. */
export function emailCodePending(userId: string): boolean {
  return dbApi.userEmailCodePending(userId);
}

/** Whether a limited session may make this request. */
export function emailCodeGateAllows(method: string, path: string): boolean {
  return ALLOWED.some((e) => e.method === method && e.path.test(path));
}

/**
 * Answers 403 `email_code_required` and returns `true` when the account waits
 * for its code and the request is not one of the few it may make.
 */
export function rejectPendingEmailCode(req: Request, res: Response, userId: string): boolean {
  if (!emailCodePending(userId) || emailCodeGateAllows(req.method, req.path)) return false;
  res.status(403).json(apiError('email_code_required', EMAIL_CODE_REQUIRED_MESSAGE));
  return true;
}
