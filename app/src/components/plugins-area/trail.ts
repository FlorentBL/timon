/**
 * The views the reader went through inside the Plugins area, to name the back
 * button and to know whether the browser's back stays inside.
 */
export type Trail = string[];

/** Coming back to the view before this one takes a step off; anything else adds one. */
export function visit(trail: Trail, path: string): Trail {
  if (trail.at(-1) === path) return trail;
  if (trail.at(-2) === path) return trail.slice(0, -1);
  return [...trail, path];
}
