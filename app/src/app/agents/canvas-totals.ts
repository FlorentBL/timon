/**
 * The per-agent figures of the Agents canvas (events, cost, tokens, last
 * mission), from one read of the mission list. A daemon that knows
 * `?totals=agent` sends them summed (`agent_totals`); an older one sends the
 * whole page, summed here the way the canvas always did. Both give the same
 * figures for the same page.
 */
export type CanvasAgentTotals = { events: number; cost: number; tokIn: number; tokOut: number; lastAction: string };

type PageMission = {
  id: string; agent_name: string; status: string;
  event_count?: number | null; total_cost_usd?: number | null; tokens_in?: number | null; tokens_out?: number | null;
};
type DaemonTotals = {
  events: number; cost: number; tokens_in: number; tokens_out: number; last: { id: string; status: string };
};

const lastActionOf = (last: { id: string; status: string } | undefined) =>
  last ? `mission ${last.id.slice(0, 8)} · ${last.status}` : '—';

/** The figures of `agent`, from the daemon's sums when the answer has them, else from its rows. */
export function canvasAgentTotals(
  body: { missions?: readonly PageMission[]; agent_totals?: Record<string, DaemonTotals> },
  agent: string,
): CanvasAgentTotals {
  if (body.agent_totals && typeof body.agent_totals === 'object') {
    // Own keys only: an agent named `constructor` or `__proto__` must not
    // read what every object inherits.
    const t = Object.prototype.hasOwnProperty.call(body.agent_totals, agent) ? body.agent_totals[agent] : undefined;
    return t
      ? { events: t.events, cost: t.cost, tokIn: t.tokens_in, tokOut: t.tokens_out, lastAction: lastActionOf(t.last) }
      : { events: 0, cost: 0, tokIn: 0, tokOut: 0, lastAction: lastActionOf(undefined) };
  }
  const mine = (body.missions ?? []).filter((m) => m.agent_name === agent);
  return {
    events: mine.reduce((s, m) => s + (m.event_count || 0), 0),
    cost: mine.reduce((s, m) => s + (m.total_cost_usd || 0), 0),
    tokIn: mine.reduce((s, m) => s + (m.tokens_in || 0), 0),
    tokOut: mine.reduce((s, m) => s + (m.tokens_out || 0), 0),
    lastAction: lastActionOf(mine[0]),
  };
}
