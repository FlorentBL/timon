/** Generated data and frame statistics shared by the renderer, Electron and tests. */
export const WITNESS_WORKSPACES = 10;
export const WITNESS_PROJECTS_PER_WORKSPACE = 3;
export const WITNESS_SUBAGENTS_PER_PROJECT = 4;
// Ten distinct hues: the halos and the links take the workspace's colour.
export const WITNESS_COLOURS = ['#e11d48', '#ea580c', '#ca8a04', '#16a34a', '#0d9488', '#0284c7', '#4f46e5', '#9333ea', '#db2777', '#64748b'];
const SUBAGENT_ROLES = ['coder', 'reviewer', 'merger', 'librarian'];

const pad = (n) => String(n).padStart(2, '0');

/**
 * The generated company, as plain data. Per workspace `ws-NN`: three projects
 * `proj-NN`; per project one lead `pNN.lead` and four sub-agents `pNN.a1`..`a4`
 * reporting to it. The first project's lead of a workspace leads the
 * workspace, the other leads report to it.
 */
export function witnessShape() {
  const workspaces = [];
  const projects = [];
  const agents = [];
  for (let w = 1; w <= WITNESS_WORKSPACES; w++) {
    const slug = `ws-${pad(w)}`;
    const firstProject = (w - 1) * WITNESS_PROJECTS_PER_WORKSPACE + 1;
    const lead = `p${pad(firstProject)}.lead`;
    workspaces.push({ slug, color: WITNESS_COLOURS[w - 1], lead });
    for (let p = firstProject; p < firstProject + WITNESS_PROJECTS_PER_WORKSPACE; p++) {
      const project = `proj-${pad(p)}`;
      projects.push({ slug: project, name: `Project ${pad(p)}`, workspace: slug });
      const projectLead = `p${pad(p)}.lead`;
      agents.push({ name: projectLead, project, reportsTo: projectLead === lead ? null : lead, role: 'orchestrator' });
      for (let a = 1; a <= WITNESS_SUBAGENTS_PER_PROJECT; a++) {
        agents.push({ name: `p${pad(p)}.a${a}`, project, reportsTo: projectLead, role: SUBAGENT_ROLES[a - 1] });
      }
    }
  }
  return { workspaces, projects, agents };
}

/** The same read payloads as a new install, with no server or credentials. */
export function witnessResponses() {
  const { agents, projects, workspaces } = witnessShape();
  return {
    agents: [
      { name: 'witness', role: 'orchestrator', main: true },
      ...agents.map(({ reportsTo, ...agent }) => ({ ...agent, reports_to: reportsTo, main: false })),
    ],
    projects,
    workspaces: workspaces.map(({ slug, color, lead }) => ({
      slug, name: slug, color, lead_agent: lead,
      projects: projects.filter((p) => p.workspace === slug).map((p) => p.slug),
    })),
  };
}

const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : 0);
const round = (value, digits = 1) => Number(value.toFixed(digits));

/**
 * Frame statistics from the timestamps `requestAnimationFrame` handed a page,
 * in milliseconds. A frame is long past `longMs` (30 frames per second is
 * 33.3 ms), and a stall at 1.5 refresh intervals of 60 Hz.
 */
export function summariseFrames(stamps, { longMs = 33.4, stallMs = 25 } = {}) {
  if (stamps.length < 2) return { frames: stamps.length, seconds: 0, fps: 0, p50: 0, p95: 0, p99: 0, max: 0, long: 0, stalls: 0 };
  const gaps = [];
  // Avoid counting 33.400000000001 ms as a gap over the 33.4 ms threshold.
  for (let i = 1; i < stamps.length; i++) gaps.push(round(stamps[i] - stamps[i - 1], 3));
  const seconds = (stamps[stamps.length - 1] - stamps[0]) / 1000;
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    frames: stamps.length,
    seconds: round(seconds, 2),
    fps: seconds > 0 ? round(gaps.length / seconds) : 0,
    p50: round(quantile(sorted, 0.5)),
    p95: round(quantile(sorted, 0.95)),
    p99: round(quantile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1]),
    long: gaps.filter((gap) => gap > longMs).length,
    stalls: gaps.filter((gap) => gap > stallMs).length,
  };
}

/** The median of a list of numbers; 0 for none. */
export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * The share of the main thread each kind of work took over a window, from two
 * readings of Chrome's `Performance.getMetrics` (cumulative seconds).
 */
export function busyShare(before, after, seconds) {
  const delta = (name) => Math.max(0, (after[name] ?? 0) - (before[name] ?? 0));
  const share = (name) => (seconds > 0 ? round((delta(name) / seconds) * 100) : 0);
  return { script: share('ScriptDuration'), layout: share('LayoutDuration'), style: share('RecalcStyleDuration'), task: share('TaskDuration') };
}
