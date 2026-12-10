/**
 * What an agent asks for with `computer_use_propose`, read and worked out the
 * way the daemon does when the person allows it
 * (orchestrator/src/plugins-bundled/computer-use/proposals.ts): the app and the
 * daemon are separate packages, no import possible.
 */

import { normalizeAllowedApps, type AllowedApp } from './computer-use';

export const COMPUTER_USE_PROPOSAL_KIND = 'computer-use';

export type ProposalMachine = { id: string | null; name: string | null };

export type ComputerUseProposal = {
  agent: string;
  /** Each with the mode it will get (a card drawn before the modes existed holds bare names: the foreground). */
  addApps: AllowedApp[];
  removeApps: string[];
  enable?: boolean;
  /** The computer asked for, settled by the daemon; `name` null = the machine the agent runs on. Absent: no change. */
  machine?: ProposalMachine;
  before: { enabled: boolean; apps: AllowedApp[]; defaultMode: AllowedApp['mode']; machine?: ProposalMachine };
  expiresAt: number;
  /** Raised by Timon after a refused action: the application as the desktop read it. Such a card offers two scopes. */
  auto?: RefusedApp;
  /** How it was allowed, once allowed from such a card. */
  scope?: ComputerUseScope;
};

export type RefusedApp = { app: string; bundle: string | null; exe: string | null };
export const COMPUTER_USE_SCOPES = ['conversation', 'always'] as const;
export type ComputerUseScope = (typeof COMPUTER_USE_SCOPES)[number];

function parseAuto(value: unknown): RefusedApp | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const a = value as Record<string, unknown>;
  if (typeof a.app !== 'string' || !a.app) return undefined;
  return { app: a.app, bundle: typeof a.bundle === 'string' ? a.bundle : null, exe: typeof a.exe === 'string' ? a.exe : null };
}

function parseMachine(value: unknown): ProposalMachine | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const m = value as Record<string, unknown>;
  return { id: typeof m.id === 'string' ? m.id : null, name: typeof m.name === 'string' ? m.name : null };
}

const strings = (value: unknown): string[] | null => (
  Array.isArray(value) && value.every((v) => typeof v === 'string') ? value as string[] : null
);

export function parseComputerUseProposal(payload: unknown): ComputerUseProposal | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const p = payload as Record<string, unknown>;
  const before = p.before as Record<string, unknown> | undefined;
  const removeApps = strings(p.removeApps);
  const entries = (value: unknown): boolean => Array.isArray(value) && value.every((v) => typeof v === 'string' || (typeof v === 'object' && v !== null && typeof (v as { app?: unknown }).app === 'string'));
  if (typeof p.agent !== 'string' || !entries(p.addApps) || !removeApps || !before || typeof before.enabled !== 'boolean' || !entries(before.apps)) return null;
  const defaultMode = before.defaultMode === 'background' ? 'background' : 'foreground';
  return {
    agent: p.agent, addApps: normalizeAllowedApps(p.addApps, defaultMode), removeApps,
    before: { enabled: before.enabled, apps: normalizeAllowedApps(before.apps, defaultMode), defaultMode, ...(parseMachine(before.machine) ? { machine: parseMachine(before.machine)! } : {}) },
    ...(typeof p.enable === 'boolean' ? { enable: p.enable } : {}),
    ...(parseMachine(p.machine) ? { machine: parseMachine(p.machine)! } : {}),
    expiresAt: typeof p.expiresAt === 'number' ? p.expiresAt : 0,
    ...(parseAuto(p.auto) ? { auto: parseAuto(p.auto)! } : {}),
    ...(p.scope === 'conversation' || p.scope === 'always' ? { scope: p.scope } : {}),
  };
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The allowed applications once the proposal is applied: additions last, no duplicate, removals by name;
 * adding one already listed sets its mode (the first spelling stays).
 */
export function appsAfter(proposal: ComputerUseProposal): AllowedApp[] {
  const kept = proposal.before.apps.filter((entry) => !proposal.removeApps.some((gone) => same(gone, entry.app)));
  for (const wanted of proposal.addApps) {
    const at = kept.findIndex((have) => same(have.app, wanted.app));
    if (at >= 0) kept[at] = { app: kept[at]!.app, mode: wanted.mode };
    else kept.push({ app: wanted.app.trim(), mode: wanted.mode });
  }
  return kept;
}

export function enabledAfter(proposal: ComputerUseProposal): boolean {
  return proposal.enable ?? proposal.before.enabled;
}

/**
 * How an open window names an application the agent called loosely ("discord"
 * for "Discord"): the window's own name, when exactly one application matches
 * and it is not spelled the way the agent wrote it. Null otherwise — the name
 * is then kept as written, which the desktop compares without regard to case.
 */
export function openAppName(typed: string, windows: readonly { app: string }[]): string | null {
  const wanted = typed.trim().toLowerCase().replace(/\.exe$/, '');
  if (!wanted) return null;
  const names = [...new Set(windows.map((w) => w.app.trim()).filter(Boolean))];
  const exact = names.filter((n) => n.toLowerCase().replace(/\.exe$/, '') === wanted);
  const found = exact.length ? exact : names.filter((n) => n.toLowerCase().includes(wanted));
  return found.length === 1 && found[0] !== typed.trim() ? found[0]! : null;
}

/** The computer driven once applied: the asked one, else the unchanged one (null name = the agent's own machine). */
export function machineAfter(proposal: ComputerUseProposal): ProposalMachine | undefined {
  return proposal.machine ?? proposal.before.machine;
}
