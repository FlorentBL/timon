/**
 * Pure geometry of a drag on the Agents canvas: how near the pointer must be
 * to a node to attach to it, the ring that lights the target, and how a
 * dragged group pushes the others aside.
 * Canvas units throughout; the caller passes the zoom where it matters.
 */

export type Offset = { dx: number; dy: number };

/** A footprint placed on the canvas: a disc by its centre, a box by its top-left corner. */
export type PushShape =
  | { kind: 'circle'; x: number; y: number; r: number }
  | { kind: 'rect'; x: number; y: number; width: number; height: number };

/** What moves as one when pushed: a constellation, a zone and what it holds. */
export type PushBody = { id: string; shapes: readonly PushShape[] };

/** Pointer distance, in screen pixels, under which a node becomes the attach target. */
export const ATTACH_SCREEN_PX = 40;

/** The attach distance in canvas units: the same on screen whatever the zoom. */
export function attachRadius(zoom: number, screenPx = ATTACH_SCREEN_PX): number {
  return screenPx / (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
}

/** The attach ring, in canvas units: a circle whatever it lights, a node or a region. */
export type AttachRing = { x: number; y: number; r: number };

/** Room between an avatar's disc and the ring around it: clear of the avatar's own rings. */
const RING_MARGIN = 11;

/** The ring around a node: its avatar plus a margin, never its push footprint, which may be a box. */
export function nodeRing(at: { x: number; y: number }, avatarRadius: number): AttachRing {
  return { x: at.x, y: at.y, r: avatarRadius + RING_MARGIN };
}

/** The ring of a region no node stands for: centred in it, as wide as its short side. */
export function regionRing(bounds: { x: number; y: number; width: number; height: number }, pad = 5): AttachRing {
  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
    r: Math.max(0, Math.min(bounds.width, bounds.height)) / 2 + pad,
  };
}

function moved(shape: PushShape, o: Offset): PushShape {
  return o.dx || o.dy ? { ...shape, x: shape.x + o.dx, y: shape.y + o.dy } : shape;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * How far `b` must move to clear `a` by `gap`, or null when they are apart.
 * A box is left through its nearest side, a disc along the line of centres.
 */
export function separation(a: PushShape, b: PushShape, gap: number): Offset | null {
  if (a.kind === 'circle' && b.kind === 'circle') {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy);
    const need = a.r + b.r + gap;
    if (d >= need) return null;
    const [ux, uy] = d > 1e-6 ? [dx / d, dy / d] : [1, 0];
    return { dx: ux * (need - d), dy: uy * (need - d) };
  }
  if (a.kind === 'rect' && b.kind === 'rect') {
    const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + gap;
    const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + gap;
    if (ox <= 0 || oy <= 0) return null;
    const sx = Math.sign(b.x + b.width / 2 - (a.x + a.width / 2)) || 1;
    const sy = Math.sign(b.y + b.height / 2 - (a.y + a.height / 2)) || 1;
    return ox <= oy ? { dx: sx * ox, dy: 0 } : { dx: 0, dy: sy * oy };
  }
  const circle = a.kind === 'circle' ? a : (b as Extract<PushShape, { kind: 'circle' }>);
  const box = a.kind === 'rect' ? a : (b as Extract<PushShape, { kind: 'rect' }>);
  const need = circle.r + gap;
  const px = clamp(circle.x, box.x, box.x + box.width);
  const py = clamp(circle.y, box.y, box.y + box.height);
  const d = Math.hypot(circle.x - px, circle.y - py);
  // The disc's centre is inside the box: out through the nearest side.
  if (d < 1e-6) {
    const sides = [
      { gap: circle.x - box.x, dx: -1, dy: 0 },
      { gap: box.x + box.width - circle.x, dx: 1, dy: 0 },
      { gap: circle.y - box.y, dx: 0, dy: -1 },
      { gap: box.y + box.height - circle.y, dx: 0, dy: 1 },
    ];
    const side = sides.reduce((best, s) => (s.gap < best.gap ? s : best));
    const depth = side.gap + need;
    // Whoever moves (`b`) goes the way that pulls them apart.
    const sign = a === circle ? 1 : -1;
    return { dx: sign * -side.dx * depth || 0, dy: sign * -side.dy * depth || 0 };
  }
  if (d >= need) return null;
  // Unit vector from the box toward the disc.
  const ux = (circle.x - px) / d;
  const uy = (circle.y - py) / d;
  const sign = a === box ? 1 : -1;
  return { dx: sign * ux * (need - d) || 0, dy: sign * uy * (need - d) || 0 };
}

function deepest(a: readonly PushShape[], b: readonly PushShape[], gap: number): Offset | null {
  let best: Offset | null = null;
  let size = 0;
  for (const sa of a) {
    for (const sb of b) {
      const v = separation(sa, sb, gap);
      if (!v) continue;
      const n = Math.hypot(v.dx, v.dy);
      if (n > size) { size = n; best = v; }
    }
  }
  return best;
}

/**
 * Where each body goes so that none overlaps the dragged group. A body the
 * group touches moves out of its way, and pushes in turn the ones it then
 * runs into; a body never pushes back one moved before it, so the chain
 * settles. Bodies left alone get no entry. Pure and deterministic.
 */
export function resolvePush(
  mover: readonly PushShape[],
  bodies: readonly PushBody[],
  gap = 12,
  rounds = 32,
): Map<string, Offset> {
  const offsets = new Map<string, Offset>(bodies.map((body) => [body.id, { dx: 0, dy: 0 }]));
  // Order in which bodies were first pushed: a body only gives way to an earlier one.
  const rank = new Map<string, number>();
  const shapesOf = (body: PushBody) => body.shapes.map((shape) => moved(shape, offsets.get(body.id)!));
  const push = (body: PushBody, by: Offset) => {
    const o = offsets.get(body.id)!;
    o.dx += by.dx;
    o.dy += by.dy;
    if (!rank.has(body.id)) rank.set(body.id, rank.size);
  };
  for (let round = 0; round < rounds; round++) {
    let changed = false;
    for (const body of bodies) {
      const v = deepest(mover, shapesOf(body), gap);
      if (v) { push(body, v); changed = true; }
    }
    const pushers = bodies.filter((body) => rank.has(body.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    for (const a of pushers) {
      for (const b of bodies) {
        if (b === a) continue;
        const rb = rank.get(b.id);
        if (rb !== undefined && rb < rank.get(a.id)!) continue;
        const v = deepest(shapesOf(a), shapesOf(b), gap);
        if (v) { push(b, v); changed = true; }
      }
    }
    if (!changed) break;
  }
  for (const [id, o] of offsets) if (!o.dx && !o.dy) offsets.delete(id);
  return offsets;
}
