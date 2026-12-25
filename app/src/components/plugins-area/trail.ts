/**
 * The views the reader went through inside the Plugins area, to name the back
 * button and to know whether the browser's back stays inside.
 */
import { PLUGINS_INSTALL } from '@/lib/plugins-routes';

export type Trail = string[];

/**
 * Coming back to the view before this one takes a step off; anything else adds
 * one. The page of a file being installed keeps no step: once left, there is
 * nothing to go back to.
 */
export function visit(trail: Trail, path: string): Trail {
  if (trail.at(-1) === path) return trail;
  if (trail.at(-2) === path) return trail.slice(0, -1);
  return [...(trail.at(-1) === PLUGINS_INSTALL ? trail.slice(0, -1) : trail), path];
}
