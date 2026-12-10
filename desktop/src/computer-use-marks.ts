/**
 * Click by number: an annotated capture numbers the elements an agent can act on, and a later click,
 * move, scroll or accessibility action names a number instead of guessing coordinates.
 *
 * The choice of the elements, their numbering and the check that a number still holds live here, pure
 * and tested. The service reads the tree and the windows, the macOS helper draws the numbers.
 */
import { elementId, type A11yBounds, type A11yRawNode } from './computer-use-a11y.js';
import { frameTransform, type DisplayInfo, type Frame } from './computer-use-geometry.js';

/** How many marks a capture carries when the caller names no cap, and the most it may ask for. */
export const MARKS_DEFAULT_MAX = 80;
export const MARKS_MAX = 200;
/** What a mark keeps of the element's name: enough to tell two buttons apart, and no more tokens. */
const MARK_NAME_CAP = 60;
/** Under this many points on a side, an element is a hairline nobody clicks: not numbered. */
const MIN_SIDE = 4;
/** A window that moved or changed size by more than this (points) makes its marks stale. */
const MOVE_TOLERANCE = 1;

/**
 * The actions that make an element worth a number. `scroll_into_view` alone does not: every element
 * inside a scroll view has it, text included.
 */
const ACTIONABLE = new Set(['press', 'focus', 'set_value', 'select', 'expand', 'collapse', 'show_menu']);
/** The roles an agent most often means: they win the cap over containers that merely accept a focus. */
const CONTROLS = new Set(['button', 'textfield', 'textarea', 'checkbox', 'radio', 'combobox', 'link', 'tab', 'menuitem', 'listitem', 'slider', 'row', 'cell']);
/** Containers that cover most of the capture are its background, not a target. */
const CONTAINERS = new Set(['group', 'other', 'list', 'table', 'window', 'toolbar', 'menu', 'menubar', 'tablist', 'image', 'text', 'scrollbar']);

/** A numbered element, in screen points of the virtual desktop (the tree's own coordinates). */
export interface ScreenMark {
  n: number;
  /** The element id of `a11y_action`: `<window id>#<path>`. */
  id: string;
  role: string;
  name: string;
  /** The part of the element that shows on the capture. */
  bounds: A11yBounds;
}

/** A mark as the agent reads it: `x, y, w, h` in the pixels of the capture, as the clicks take them. */
export interface ImageMark { n: number; id: string; role: string; name: string; x: number; y: number; w: number; h: number }

/** The last annotated capture: what a number means until the next capture. */
export interface MarkSnapshot {
  windowId: string;
  /** The window's rectangle when the capture was taken; null when the system gave none. */
  windowBounds: A11yBounds | null;
  frame: Frame;
  marks: readonly ScreenMark[];
}

export interface SelectOptions {
  windowId: string;
  /** What the capture shows, in screen points of the virtual desktop. */
  area: A11yBounds;
  /** The windows in front of the window read: an element under one of them cannot be clicked. */
  occluders?: readonly A11yBounds[];
  /** The cap, MARKS_DEFAULT_MAX when absent. */
  max?: number;
}

const finite = (value: number): boolean => Number.isFinite(value);
const parentPath = (path: string): string | null => path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : null;

function intersect(a: A11yBounds, b: A11yBounds): A11yBounds | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

const contains = (box: A11yBounds, x: number, y: number): boolean => x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;
const area = (box: A11yBounds): number => box.width * box.height;
const usable = (box: A11yBounds | undefined): box is A11yBounds =>
  !!box && [box.x, box.y, box.width, box.height].every(finite) && box.width >= 1 && box.height >= 1;

/** How much two rectangles are the same one: their intersection over their union. */
function overlap(a: A11yBounds, b: A11yBounds): number {
  const both = intersect(a, b);
  if (!both) return 0;
  const shared = area(both);
  return shared / (area(a) + area(b) - shared);
}

/**
 * The elements to number, numbered in reading order. An element is kept when it accepts an action (press,
 * focus, set_value…), is enabled, and shows: its rectangle, cut to the capture and to each ancestor that
 * has one (a list scrolled past hides its rows), is at least MIN_SIDE points on each side, and its centre is
 * under no window in front. An element that is the same rectangle as one already kept (a row and its only
 * cell) is left out. Over the cap, the controls (buttons, fields, links…) come before the containers that
 * merely take a focus, then the higher placed, then the larger. The numbers go by the top edge, top to
 * bottom, then left to right, so the same screen gives the same numbers.
 *
 * A password field gets a number and its name only: a mark never carries a value.
 */
export function selectMarks(nodes: readonly A11yRawNode[], options: SelectOptions): ScreenMark[] {
  const max = Math.max(1, Math.min(MARKS_MAX, Math.floor(options.max ?? MARKS_DEFAULT_MAX)));
  const occluders = (options.occluders ?? []).filter(usable);
  const byPath = new Map<string, A11yRawNode>();
  for (const node of nodes) byPath.set(node.path, node);
  const captureArea = area(options.area);

  const candidates: Array<{ node: A11yRawNode; visible: A11yBounds; order: number }> = [];
  nodes.forEach((node, order) => {
    if (node.path === '0' || node.enabled === false) return;
    if (!node.actions.some((action) => ACTIONABLE.has(action))) return;
    if (!usable(node.bounds)) return;
    let visible: A11yBounds | null = intersect(node.bounds, options.area);
    for (let path = parentPath(node.path); visible && path !== null; path = parentPath(path)) {
      const bounds = byPath.get(path)?.bounds;
      // An ancestor with no rectangle, or an empty one (some toolkits give 0×0 groups), clips nothing.
      if (usable(bounds)) visible = intersect(visible, bounds);
    }
    if (!visible || visible.width < MIN_SIDE || visible.height < MIN_SIDE) return;
    // The capture's background: a container over most of it is no target.
    if (CONTAINERS.has(node.role) && area(visible) > captureArea * 0.5) return;
    const cx = visible.x + visible.width / 2;
    const cy = visible.y + visible.height / 2;
    if (occluders.some((box) => contains(box, cx, cy))) return;
    candidates.push({ node, visible, order });
  });

  // Parents come before their children: the first of two identical rectangles is kept.
  const distinct: typeof candidates = [];
  for (const candidate of candidates) {
    if (distinct.some((kept) => overlap(kept.visible, candidate.visible) >= 0.9)) continue;
    distinct.push(candidate);
  }

  const chosen = distinct.length <= max ? distinct : [...distinct].sort((a, b) => {
    const controlA = CONTROLS.has(a.node.role) ? 0 : 1;
    const controlB = CONTROLS.has(b.node.role) ? 0 : 1;
    if (controlA !== controlB) return controlA - controlB;
    if (a.visible.y !== b.visible.y) return a.visible.y - b.visible.y;
    if (area(a.visible) !== area(b.visible)) return area(b.visible) - area(a.visible);
    return a.order - b.order;
  }).slice(0, max);

  // Reading order: by the top edge, where the number is drawn (5 points apart count as the same row), then left to right.
  const row = (box: A11yBounds): number => Math.round(box.y / 10);
  chosen.sort((a, b) => row(a.visible) - row(b.visible) || a.visible.x - b.visible.x || a.order - b.order);

  return chosen.map(({ node, visible }, index) => ({
    n: index + 1,
    id: elementId(options.windowId, node.path),
    role: node.role,
    name: node.name.length > MARK_NAME_CAP ? `${node.name.slice(0, MARK_NAME_CAP)}…` : node.name,
    bounds: visible,
  }));
}

/** The marks in the pixels of the capture, the frame the agent's coordinates are read in. */
export function imageMarks(marks: readonly ScreenMark[], display: DisplayInfo, frame: Frame): ImageMark[] {
  const { x, y, sx, sy } = frameTransform(display, frame);
  return marks.map((mark) => ({
    n: mark.n, id: mark.id, role: mark.role, name: mark.name,
    x: Math.round((mark.bounds.x - x) * sx), y: Math.round((mark.bounds.y - y) * sy),
    w: Math.max(1, Math.round(mark.bounds.width * sx)), h: Math.max(1, Math.round(mark.bounds.height * sy)),
  }));
}

/** A number that no longer holds: the agent takes a new annotated capture. */
export class MarkStaleError extends Error {}

/**
 * The mark `n` of the last annotated capture, or MarkStaleError: no annotated capture since the last
 * capture, no such number on it, or its window gone, moved or resized since (`current` is the window's
 * rectangle now, null when it is gone).
 */
export function resolveMark(snapshot: MarkSnapshot | null, n: number, current: A11yBounds | null | undefined): ScreenMark {
  if (!snapshot) throw new MarkStaleError('No annotated capture is current: a number only holds until the next capture. Take a screenshot with marks, then use its numbers.');
  const mark = snapshot.marks.find((entry) => entry.n === n);
  if (!mark) throw new MarkStaleError(`The last annotated capture has no mark ${n}: it has 1 to ${snapshot.marks.length}.`);
  if (current === null) throw new MarkStaleError('The window of the last annotated capture is gone. Take a new screenshot with marks.');
  const before = snapshot.windowBounds;
  if (current && before) {
    const moved = Math.abs(current.x - before.x) > MOVE_TOLERANCE || Math.abs(current.y - before.y) > MOVE_TOLERANCE
      || Math.abs(current.width - before.width) > MOVE_TOLERANCE || Math.abs(current.height - before.height) > MOVE_TOLERANCE;
    if (moved) throw new MarkStaleError('The window moved or changed size since the annotated capture. Take a new screenshot with marks.');
  }
  return mark;
}

/** The centre of a mark, in points of the display (what an input action takes). */
export function markCentre(mark: ScreenMark, display: DisplayInfo): { x: number; y: number } {
  return {
    x: mark.bounds.x + mark.bounds.width / 2 - (display.originX ?? 0),
    y: mark.bounds.y + mark.bounds.height / 2 - (display.originY ?? 0),
  };
}
