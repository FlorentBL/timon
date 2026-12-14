/**
 * Pure side of the workspace wheel of the Agents canvas: an endless ring of
 * cards, the place each takes in the fan, where a released wheel comes to
 * rest, and what a key does. Positions are counted in cards, on a line that
 * never ends: card `i` of a ring of `n` sits at every position `i + k·n`.
 * Nothing here touches the DOM.
 */

/** Cards shown on each side of the centred one, at most. */
export const MAX_REACH = 3;
/** Distance between two neighbours of the fan, in pixels, before scaling. */
export const CARD_SPACING = 72;
export const CARD_WIDTH = 108;
export const CARD_HEIGHT = 140;
/** How far a release carries the wheel: its speed, held for this long. */
const GLIDE_MS = 260;
/** A flick never spins the wheel further than this many cards. */
const MAX_FLING = 6;
/** A wheel notch of a mouse, in pixels: one card. */
const WHEEL_NOTCH = 100;
/** Width over which a card fades out at the edge of the fan, in cards. */
const FADE = 0.5;

/** `value` brought back into `[0, size)`, whatever its sign. */
export function wrapIndex(value: number, size: number): number {
  if (size <= 0) return 0;
  return ((value % size) + size) % size;
}

/**
 * Signed distance from `position` to slot `slot` along the shorter side of the
 * ring, in `[-size/2, size/2)`: negative on the left, positive on the right.
 */
export function ringOffset(slot: number, position: number, size: number): number {
  if (size <= 0) return 0;
  return wrapIndex(slot - position + size / 2, size) - size / 2;
}

/**
 * Slots a ring of `count` cards is drawn with. Two cards alone cannot loop
 * without one of them jumping from a side to the other in plain sight: each
 * is shown twice, so the wheel still turns both ways.
 */
export function ringSize(count: number): number {
  return count === 2 ? 4 : Math.max(0, count);
}

/** The card a slot shows. */
export function cardOfSlot(slot: number, count: number): number {
  return count > 0 ? wrapIndex(slot, count) : 0;
}

/** Cards the fan can show on each side: what the width allows, never more than the ring holds. */
export function fanReach(width: number, size: number): number {
  const held = Math.floor((size - 1) / 2);
  let reach = 0;
  while (reach < Math.min(MAX_REACH, held) && fanExtent(reach + 1, size) <= width / 2) reach += 1;
  return reach;
}

/**
 * The slots to mount around `centre`, nearest first on each side: the fan and
 * one card past each edge, which fades in as the wheel turns. A slot is listed
 * once, however small the ring.
 */
export function fanSlots(centre: number, size: number, reach: number): number[] {
  if (size <= 0) return [];
  const span = Math.min(reach + 1, Math.floor(size / 2));
  const slots: number[] = [];
  for (let step = -span; step <= span; step += 1) {
    const slot = wrapIndex(Math.round(centre) + step, size);
    if (!slots.includes(slot)) slots.push(slot);
  }
  return slots;
}

/** The neighbours of a card: the one a turn to the left brings, and to the right. */
export function neighbours(index: number, count: number): { previous: number; next: number } {
  return { previous: wrapIndex(index - 1, count), next: wrapIndex(index + 1, count) };
}

/** Where a card stands in the fan, from its signed distance to the centre. */
export type FanPose = { x: number; y: number; rotate: number; scale: number; opacity: number; z: number };

/**
 * A hand of cards: the centred one upright, in front and full size, the
 * others turned and lowered along an arc, smaller as they go. Past the edge
 * (`reach`, or the far side of a small ring) a card is invisible, so a card
 * that wraps around the ring never jumps on screen.
 */
export function fanPose(offset: number, reach: number, size: number): FanPose {
  const distance = Math.abs(offset);
  const edge = Math.min(reach + FADE, size / 2);
  const near = Math.min(distance, 1);
  const far = Math.max(0, distance - 1);
  return {
    x: offset * CARD_SPACING,
    y: 3 * distance * distance,
    rotate: offset * 6,
    scale: 1 - 0.16 * near - 0.05 * far,
    opacity: size <= 1 ? 1 : Math.max(0, Math.min(1, (edge - distance) / FADE)),
    z: 100 - Math.round(distance * 10),
  };
}

/**
 * How far from the centre a fan of `reach` cards a side spreads: to the upper
 * outer corner of its edge card, which leans outwards. The fan fits in a box
 * twice as wide, whatever stands beside it and however tall.
 */
export function fanExtent(reach: number, size: number): number {
  if (reach <= 0) return CARD_WIDTH / 2;
  const pose = fanPose(reach, reach, size);
  const tilt = (Math.abs(pose.rotate) * Math.PI) / 180;
  return pose.x + pose.scale * ((CARD_WIDTH / 2) * Math.cos(tilt) + CARD_HEIGHT * Math.sin(tilt));
}

/**
 * How far below the centred card's foot the fan reaches: the lower corner of
 * the card at its edge, lowered by the arc and by its own tilt. The wheel
 * stands that much higher, so no card is cut by the bottom of the page.
 */
export function fanDrop(reach: number, size: number): number {
  if (reach <= 0) return 0;
  const pose = fanPose(reach, reach, size);
  return pose.y + Math.sin((Math.abs(pose.rotate) * Math.PI) / 180) * (CARD_WIDTH / 2) * pose.scale;
}

/**
 * Where a released wheel comes to rest: its speed (cards per millisecond)
 * carries it on, and it stops on a card, never between two. A slow release
 * falls back on the nearest card.
 */
export function snapTarget(position: number, velocity: number): number {
  const carried = Math.max(-MAX_FLING, Math.min(MAX_FLING, velocity * GLIDE_MS));
  // `+ 0`: a wheel resting just left of its first card stops at 0, not at a negative zero.
  return Math.round(position + carried) + 0;
}

/** The card a still wheel settles on, for those who ask for less motion: no glide. */
export function directTarget(position: number): number {
  return Math.round(position) + 0;
}

/** Cards a wheel event turns the ring by. `mode` is the event's `deltaMode` (pixels, lines, pages). */
export function wheelCards(deltaX: number, deltaY: number, mode: number): number {
  const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
  if (mode === 2) return Math.sign(delta);
  return (mode === 1 ? delta * 33 : delta) / WHEEL_NOTCH;
}

/**
 * The shortest way round the ring from `position` to a slot showing `card`:
 * the position to aim at, on the endless line. A card the ring shows twice is
 * reached at its nearer copy.
 */
export function targetFor(card: number, position: number, count: number): number {
  const size = ringSize(count);
  if (size <= 0) return 0;
  const from = Math.round(position);
  let best = from;
  let bestDistance = Infinity;
  for (let slot = card; slot < size; slot += count) {
    const offset = ringOffset(slot, from, size);
    if (Math.abs(offset) < bestDistance) {
      bestDistance = Math.abs(offset);
      best = from + offset;
    }
  }
  return best;
}

/** What a key asks of the wheel: a turn by one card, a jump to an end, or the centred card's action. */
export type WheelKey = { kind: 'turn'; by: -1 | 1 } | { kind: 'first' } | { kind: 'last' } | { kind: 'activate' } | null;

export function wheelKey(key: string, rtl = false): WheelKey {
  switch (key) {
    case 'ArrowLeft': return { kind: 'turn', by: rtl ? 1 : -1 };
    case 'ArrowRight': return { kind: 'turn', by: rtl ? -1 : 1 };
    case 'Home': return { kind: 'first' };
    case 'End': return { kind: 'last' };
    case 'Enter': case ' ': return { kind: 'activate' };
    default: return null;
  }
}

/** The slowest the wheel turns while it has somewhere to go, in cards per millisecond. */
const MIN_SPEED = 0.0015;

/**
 * One frame of the wheel chasing its goal: it covers a share of what is left,
 * so it slows down as it arrives, but never below a walking pace, so it lands
 * exactly, and soon: the card it stops on is the choice.
 */
export function chase(position: number, goal: number, elapsedMs: number, settleMs = 110): number {
  const left = goal - position;
  const elapsed = Math.max(0, elapsedMs);
  const step = Math.max(Math.abs(left) * (1 - Math.exp(-elapsed / settleMs)), MIN_SPEED * elapsed);
  if (step >= Math.abs(left) || Math.abs(left) < 0.002) return goal;
  return position + Math.sign(left) * step;
}
