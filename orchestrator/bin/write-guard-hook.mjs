#!/usr/bin/env node
/**
 * Claude Code `PreToolUse` hook: asks the daemon whether a write tool or a
 * shell command lands in ANOTHER project's folder (TODO #1239) or, in `auto`
 * and `acceptEdits`, anywhere outside the mission's project.
 *
 * WHY A HOOK. The `--permission-prompt-tool` (`permission-mcp.mjs`) is only
 * consulted when claude's own rules decide to ask; in `auto` or `acceptEdits`
 * its classifier lets most writes through without asking anything, which is
 * how a mission once edited and committed in another project's repository. A
 * `PreToolUse` hook runs before every matching call, whatever the permission
 * mode, and its answer wins over claude's own.
 *
 * Protocol: the call arrives as JSON on stdin; the answer is JSON on stdout.
 *   - nothing printed, exit 0: no opinion, claude decides as usual (the answer
 *     for every call that stays in the mission's ground, and for every call of
 *     a mission in `bypassPermissions`, which the daemon only notes in the
 *     mission's thread);
 *   - `permissionDecision: "allow"`: a person allowed this very call in Timon;
 *   - `permissionDecision: "deny"`: refused, the reason goes to the model.
 *
 * The daemon holds the request open while a person reads the card, so there is
 * no timeout here (the settings give the hook a long one). Identity comes from
 * the claude process's environment, which the hook inherits: the mission id
 * and its own token, never the daemon-token.
 */
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

const ORCH = process.env.TIMON_ORCH_URL || process.env.TIMON_API || 'http://localhost:3000';
const MISSION_ID = process.env.TIMON_MISSION_ID || '';
const API_TOKEN = (process.env.TIMON_API_TOKEN || '').trim();
const BACKOFFS_MS = [1000, 3000, 6000];

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

function answer(decision, reason) {
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason },
  })}\n`);
}

function post(payload) {
  return new Promise((resolve, reject) => {
    const u = new URL('/api/permissions/write-guard', ORCH);
    const data = Buffer.from(JSON.stringify(payload));
    const client = u.protocol === 'https:' ? https : http;
    const req = client.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname,
      method: 'POST',
      agent: false,
      headers: {
        'content-type': 'application/json',
        'content-length': data.length,
        ...(API_TOKEN ? { authorization: `Bearer ${API_TOKEN}` } : {}),
      },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      res.on('error', reject);
    });
    req.setTimeout(0);
    req.on('error', reject);
    req.end(data);
  });
}

function parse(body) {
  try { return JSON.parse(body); } catch { return null; }
}

async function main() {
  const call = parse(await readStdin());
  if (!call || typeof call.tool_name !== 'string' || !MISSION_ID) return;
  const payload = {
    mission_id: MISSION_ID,
    tool_name: call.tool_name,
    tool_input: call.tool_input ?? {},
    tool_use_id: typeof call.tool_use_id === 'string' && call.tool_use_id ? call.tool_use_id : `hook-${Date.now()}-${process.pid}`,
  };
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await post(payload);
    } catch (err) {
      if (attempt < BACKOFFS_MS.length) {
        await new Promise((r) => setTimeout(r, BACKOFFS_MS[attempt]));
        continue;
      }
      answer('deny', `Timon could not check where this writes (${err.message}). Try again in a moment.`);
      return;
    }
    const body = parse(res.body);
    if (res.status === 200 && body) {
      if (body.decision === 'allow') answer('allow', 'Allowed by the person in Timon.');
      else if (body.decision === 'deny') answer('deny', typeof body.message === 'string' ? body.message : 'Refused by Timon.');
      return;
    }
    // A daemon older than this hook has no such route: it guards nothing, say nothing.
    if (res.status === 404 && body?.code !== 'mission_not_found') return;
    if (res.status >= 500 && attempt < BACKOFFS_MS.length) {
      await new Promise((r) => setTimeout(r, BACKOFFS_MS[attempt]));
      continue;
    }
    answer('deny', `Timon refused to check this write (HTTP ${res.status}).`);
    return;
  }
}

main().catch((err) => {
  answer('deny', `Timon could not check this write (${err?.message ?? err}).`);
});
