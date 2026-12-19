'use client';

import { createContext, useContext, useLayoutEffect } from 'react';

export type CanvasPoint = { x: number; y: number };
export type CanvasBounds = CanvasPoint & { width: number; height: number };

export type CanvasNode = {
  id: string;
  name: string;
  /** `project`: the grouping node of a project nobody leads. */
  kind: 'main' | 'workspace' | 'project' | 'agent';
  workspace: string | null;
  project: string | null;
  /** Own state, even when the node is hidden under a fold. */
  state: 'thinking' | 'needs_action' | 'done' | 'idle';
  hidden: boolean;
  folded: boolean;
  hiddenCount: number;
  pinned: boolean;
};

export type CanvasWorkspace = {
  key: string;
  label: string;
  color: string | null;
  target: string;
};

export type CanvasProject = {
  key: string;
  label: string;
  icon: string | null;
  color: string | null;
  workspace: string | null;
  target: string | null;
};

export type AgentsCanvasScene = {
  nodes: readonly CanvasNode[];
  /** Resolved reporting links, including those hidden under folds. */
  links: readonly { source: string; target: string }[];
  workspaces: readonly CanvasWorkspace[];
  projects: readonly CanvasProject[];
  /** The focused workspace, or null when all are shown. */
  workspace: string | null;
};

export type AgentsCanvasLayout = {
  positions: ReadonlyMap<string, CanvasPoint>;
  regions?: readonly {
    id: string;
    workspace: string | null;
    bounds: CanvasBounds;
    /** Existing node to delegate drops onto this region to. */
    target?: string | null;
    /** A pinned node whose offset also moves this region. */
    anchor?: string | null;
    /** Project this region stands for: an agent dropped onto it is offered to join it when no `target` takes the drop. */
    project?: string | null;
  }[];
};

/** A node's footprint, centred on the node, in canvas units: what a dragged group pushes aside. */
export type CanvasCollisionShape = { kind: 'circle'; r: number } | { kind: 'rect'; width: number; height: number };

export type AgentsCanvasStyle = {
  /** Pure placement in canvas coordinates, with hidden nodes supplied for context. */
  layout(scene: AgentsCanvasScene, frame: CanvasBounds): AgentsCanvasLayout;
  /** Optional SVG decoration behind the shared avatars, in the same coordinate space. */
  paint?(layer: SVGGElement, scene: AgentsCanvasScene, layout: AgentsCanvasLayout): void;
  /** Hide reporting lines when grouping already explains the scene. Defaults to visible. */
  showLinks?: boolean;
  /** Settle at the exact layout coordinates, for styles with bounded regions. */
  precise?: boolean;
  /** Footprint of a node when a drag pushes the others aside. Null or absent: a disc around the avatar and its caption. */
  collision?(node: CanvasNode, scene: AgentsCanvasScene): CanvasCollisionShape | null;
};

export const AgentsCanvasStyleContext = createContext<((style: AgentsCanvasStyle) => () => void) | null>(null);

/** Use a stable style object. The host owns interactions and clears the layer when the style leaves. */
export function useAgentsCanvasStyle(style: AgentsCanvasStyle): void {
  const activate = useContext(AgentsCanvasStyleContext);
  useLayoutEffect(() => activate?.(style), [activate, style]);
}
