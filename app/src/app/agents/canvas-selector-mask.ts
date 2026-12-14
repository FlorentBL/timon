'use client';

/**
 * The canvas fades out under the workspace selector, as under a drop shadow:
 * not a colour laid over the graph, which would guess the page's background
 * and break on a theme, an image or a plugin's backdrop, but the canvas layer
 * itself turned transparent there, so whatever the page shows behind it shows
 * through. The hole is the union of the boxes the selector marks with
 * `WORKSPACE_SELECTOR_SHAPE_ATTR` (the wheel's cards) and, on a phone, the
 * bottom bar, each widened a little, raised a little above, run down to the
 * page's foot, then blurred: one SVG image, rebuilt only when the selector
 * moves or the page is resized, never at a tick of the simulation.
 *
 * A CSS mask does not stop the pointer: what it hides would still be hovered
 * and clicked through the gaps between the cards. The same holes, unblurred,
 * are drawn as a transparent path in the stage's SVG, above the graph: it
 * takes the pointer from the nodes under it and hands wheel and drag to the
 * zoom, which listens on the SVG.
 *
 * The same image also fades the canvas out in each corner of the page, behind
 * its buttons (`canvas-corner-fade.ts`); those fades take no pointer.
 */

import { useEffect, type RefObject } from 'react';
import { WORKSPACE_SELECTOR_SHAPE_ATTR } from '@/lib/agents-workspace-selector';
import { cornerFade, cornerFadeSvg, cornerSelectors, cornerSpecs, type CornerFade } from './canvas-corner-fade';

/** How far the clear area stands above the cards, and beside them. */
const ABOVE = 32;
const SIDE = 16;
/** Standard deviation of the fade: from clear to opaque over about four times this. */
const BLUR = 12;
const RADIUS = 24;
/** After a change, the selector may still be gliding into place: it is measured again once it stands. */
const SETTLE_MS = 320;

export type MaskBox = { left: number; top: number; right: number; bottom: number };
type Size = { width: number; height: number };

/** Each box widened, raised, and run down past the frame's foot, so the blur does not lighten it. */
export function maskHoles(boxes: readonly MaskBox[], frame: Size): MaskBox[] {
  return boxes
    .filter((box) => box.right > box.left && box.bottom > box.top && box.right > 0 && box.left < frame.width && box.top < frame.height)
    .map((box) => ({ left: box.left - SIDE, top: box.top - ABOVE, right: box.right + SIDE, bottom: frame.height + 3 * BLUR }));
}

const n = (value: number) => Math.round(value * 10) / 10;

/** The mask as a CSS image: opaque everywhere, transparent and blurred-edged in the holes, faded in the corners. */
export function maskImage(holes: readonly MaskBox[], frame: Size, corners: readonly CornerFade[] = []): string {
  const w = n(frame.width);
  const h = n(frame.height);
  const reach = 3 * BLUR;
  const shapes = holes.map((hole) =>
    `<rect x="${n(hole.left)}" y="${n(hole.top)}" width="${n(hole.right - hole.left)}" height="${n(hole.bottom - hole.top)}" rx="${RADIUS}"/>`).join('');
  const fades = cornerFadeSvg(corners);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
    + `<defs><filter id="b" filterUnits="userSpaceOnUse" x="${-reach}" y="${-reach}" width="${n(w + 2 * reach)}" height="${n(h + 2 * reach)}"><feGaussianBlur stdDeviation="${BLUR}"/></filter>${fades.defs}`
    + `<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#fff"/><g fill="#000" filter="url(#b)">${shapes}</g>${fades.shapes}</mask></defs>`
    + `<rect width="${w}" height="${h}" mask="url(#m)"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The holes as one path, in the frame's pixels, cut at its foot. */
export function shieldPath(holes: readonly MaskBox[], frame: Size): string {
  return holes.map((hole) => {
    const bottom = n(Math.min(hole.bottom, frame.height));
    return `M${n(hole.left)} ${n(hole.top)}H${n(hole.right)}V${bottom}H${n(hole.left)}Z`;
  }).join('');
}

/**
 * Keeps the mask of `layer` (the canvas's container, never the zoomed stage:
 * a wheel zoom scales that one) and the pointer shield in step with the
 * selector of the page `root` belongs to: the wheel's cards in the dock, or
 * the bottom bar on a phone (`phone`); and the corner fades in step with the
 * page's buttons.
 */
export function useSelectorMask(
  layer: RefObject<HTMLElement | null>,
  shield: RefObject<SVGPathElement | null>,
  root: RefObject<HTMLElement | null>,
  phone: boolean,
): void {
  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    const scope: ParentNode = root.current?.closest('[data-agents-page]') ?? root.current ?? document;
    const dockSelector = '[data-agents-workspace-dock]';
    const barSelector = '[data-agents-mobile-bar]';
    let frame = 0;
    let settle: number | null = null;
    let last = '';

    function paint() {
      frame = 0;
      watchCorners();
      const box = el!.getBoundingClientRect();
      const size = { width: box.width, height: box.height };
      const marked = phone
        ? [scope.querySelector(barSelector)]
        : Array.from(scope.querySelector(dockSelector)?.querySelectorAll(`[${WORKSPACE_SELECTOR_SHAPE_ATTR}]`) ?? []);
      const boxes: MaskBox[] = [];
      for (const target of marked) {
        if (!(target instanceof HTMLElement) || window.getComputedStyle(target).visibility === 'hidden') continue;
        const rect = target.getBoundingClientRect();
        boxes.push({ left: rect.left - box.left, top: rect.top - box.top, right: rect.right - box.left, bottom: rect.bottom - box.top });
      }
      const holes = size.width > 0 && size.height > 0 ? maskHoles(boxes, size) : [];
      const corners = cornerFades(box, size);
      const image = holes.length > 0 || corners.length > 0 ? maskImage(holes, size, corners) : '';
      // The same image is not decoded twice: a resize that moved nothing stops here.
      if (image === last) return;
      last = image;
      const style = el!.style;
      if (image) {
        for (const prefix of ['', '-webkit-']) {
          style.setProperty(`${prefix}mask-image`, image);
          style.setProperty(`${prefix}mask-size`, '100% 100%');
          style.setProperty(`${prefix}mask-repeat`, 'no-repeat');
        }
      } else {
        for (const prefix of ['', '-webkit-']) {
          style.removeProperty(`${prefix}mask-image`);
          style.removeProperty(`${prefix}mask-size`);
          style.removeProperty(`${prefix}mask-repeat`);
        }
      }
      shield.current?.setAttribute('d', shieldPath(holes, size));
    }
    function within(target: Element, frameBox: DOMRect): MaskBox | null {
      if (!(target instanceof HTMLElement) || window.getComputedStyle(target).visibility === 'hidden') return null;
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { left: rect.left - frameBox.left, top: rect.top - frameBox.top, right: rect.right - frameBox.left, bottom: rect.bottom - frameBox.top };
    }
    function cornerFades(frameBox: DOMRect, size: { width: number; height: number }): CornerFade[] {
      // Read on the layer: an island sets them to 0 for what it holds.
      const style = window.getComputedStyle(el!);
      const inset = (name: string) => Math.max(0, parseFloat(style.getPropertyValue(name)) || 0);
      const insets = { left: inset('--timon-nav-w'), top: inset('--timon-topbar-h') };
      const measure = (selector: string) => Array.from(scope.querySelectorAll(selector))
        .map((target) => within(target, frameBox))
        .filter((found): found is MaskBox => found !== null);
      const fades: CornerFade[] = [];
      for (const spec of cornerSpecs(phone)) {
        const marked = spec.selectors.flatMap(measure);
        const edge = spec.edge ? measure(spec.edge.selector) : [];
        const fade = cornerFade(spec, marked, edge, size, insets);
        if (fade) fades.push(fade);
      }
      return fades;
    }
    function watchCorners() {
      // A button that has just appeared is watched from now on; observing twice is harmless.
      for (const selector of corneredBy) for (const target of Array.from(scope.querySelectorAll(selector))) resize?.observe(target);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
      if (settle != null) window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        settle = null;
        if (!frame) frame = requestAnimationFrame(paint);
      }, SETTLE_MS);
    }

    // The dock (or the bar) is in the page by the time this runs: the page renders it with the canvas.
    const target = scope.querySelector(phone ? barSelector : dockSelector);
    const corneredBy = cornerSelectors(phone);
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resize?.observe(el);
    if (target) resize?.observe(target);
    // Two observers, since one keeps a single set of options per node.
    const observe = () => (typeof MutationObserver === 'undefined' ? null : new MutationObserver(schedule));
    const placed = observe();
    const content = observe();
    if (target) {
      // The dock is placed by its own inline style.
      placed?.observe(target, { attributes: true, attributeFilter: ['style', 'data-raised'] });
      // The wheel adds and drops cards, and lowers them; its cards' own style is left out, a turn rewrites it at every frame.
      content?.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-folded'] });
    }
    // The page's buttons come and go (a view's controls, a rail's toggle), and the canvas's controls move aside
    // for the widget rail: the page's own children and those controls are watched, never the graph, which a tick rewrites.
    const buttons = observe();
    const page = scope instanceof Element ? scope : null;
    if (page) buttons?.observe(page, { childList: true });
    if (phone) {
      const bar = scope.querySelector(barSelector);
      if (bar) buttons?.observe(bar, { childList: true, subtree: true });
    }
    for (const controls of Array.from(scope.querySelectorAll('[data-agents-canvas-controls]'))) {
      buttons?.observe(controls, { attributes: true, attributeFilter: ['class'] });
    }
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (settle != null) window.clearTimeout(settle);
      resize?.disconnect();
      placed?.disconnect();
      content?.disconnect();
      buttons?.disconnect();
      window.removeEventListener('resize', schedule);
      for (const prefix of ['', '-webkit-']) {
        el.style.removeProperty(`${prefix}mask-image`);
        el.style.removeProperty(`${prefix}mask-size`);
        el.style.removeProperty(`${prefix}mask-repeat`);
      }
      shield.current?.setAttribute('d', '');
    };
  }, [layer, shield, root, phone]);
}
