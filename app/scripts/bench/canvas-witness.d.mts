export const WITNESS_WORKSPACES: number;
export const WITNESS_PROJECTS_PER_WORKSPACE: number;
export const WITNESS_SUBAGENTS_PER_PROJECT: number;
export const WITNESS_COLOURS: string[];

export type WitnessAgent = { name: string; project: string; reportsTo: string | null; role: string };
export type WitnessShape = {
  workspaces: { slug: string; color: string; lead: string }[];
  projects: { slug: string; name: string; workspace: string }[];
  agents: WitnessAgent[];
};
export function witnessShape(): WitnessShape;

export function witnessResponses(): {
  agents: { name: string; main: boolean; role: string; project?: string; reports_to?: string | null }[];
  projects: WitnessShape['projects'];
  workspaces: { slug: string; name: string; color: string; lead_agent: string; projects: string[] }[];
};

export type FrameSummary = { frames: number; seconds: number; fps: number; p50: number; p95: number; p99: number; max: number; long: number; stalls: number };
export function summariseFrames(stamps: readonly number[], options?: { longMs?: number; stallMs?: number }): FrameSummary;
export function median(values: readonly number[]): number;
export function busyShare(
  before: Record<string, number>,
  after: Record<string, number>,
  seconds: number,
): { script: number; layout: number; style: number; task: number };
