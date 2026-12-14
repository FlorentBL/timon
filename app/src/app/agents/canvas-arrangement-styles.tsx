'use client';

/**
 * The canvas's three arrangements as occupants of `agents.canvas.style`:
 * the canvas lays them out, drags, folds and filters them like any style.
 * Exact places: an arrangement is read at a glance, the forces would only
 * blur its ring, its line or its levels.
 */
import { useAgentsCanvasStyle, type AgentsCanvasStyle } from '@/lib/agents-canvas-style';
import { circleArrangement, lineArrangement, orgChartArrangement } from './canvas-arrangements';

const circle: AgentsCanvasStyle = { precise: true, layout: circleArrangement };
const line: AgentsCanvasStyle = { precise: true, layout: lineArrangement };
const orgChart: AgentsCanvasStyle = { precise: true, layout: orgChartArrangement };

/**
 * The org chart draws its reporting lines at right angles, as a company's
 * chart does. Read from the style object itself, not from the selected key:
 * a style that failed and fell back to the radial graph gets its rays back.
 * Product-only for now, so the plugin contract does not change.
 */
export function drawsElbowLinks(style: AgentsCanvasStyle | null | undefined): boolean {
  return style === orgChart;
}

/**
 * The Circle holds every node on its spot, the ring it is laid on drawn under
 * it. A node can still be carried, to drop it on another (an agent on a
 * project, a project on a workspace) or just to move it about: let go, it
 * glides back to its spot, nothing is pinned. Read from the style object, as
 * `drawsElbowLinks`, and product-only for the same reason.
 */
export function holdsNodesStill(style: AgentsCanvasStyle | null | undefined): boolean {
  return style === circle;
}

export function CircleCanvasStyle() {
  useAgentsCanvasStyle(circle);
  return null;
}

export function LineCanvasStyle() {
  useAgentsCanvasStyle(line);
  return null;
}

export function OrgChartCanvasStyle() {
  useAgentsCanvasStyle(orgChart);
  return null;
}
