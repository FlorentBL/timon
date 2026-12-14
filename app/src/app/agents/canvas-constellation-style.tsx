'use client';

import { useAgentsCanvasStyle, type AgentsCanvasStyle } from '@/lib/agents-canvas-style';

// No positions: the host keeps the radial graph it drew before styles existed.
const constellation: AgentsCanvasStyle = { layout: () => ({ positions: new Map() }) };

export function ConstellationCanvasStyle() {
  useAgentsCanvasStyle(constellation);
  return null;
}
