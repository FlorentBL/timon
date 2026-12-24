/**
 * The height the page can actually paint on, kept in `--timon-vvh`.
 *
 * `100dvh` is not that height on iOS: in a home-screen app
 * (`viewport-fit=cover` + a translucent status bar) it can exceed what is
 * visible, and it never follows the on-screen keyboard (WebKit ignores
 * `interactive-widget=resizes-content`). A full-page shell sized in `dvh`
 * then runs past the bottom edge and takes the composer's control row with
 * it. `window.visualViewport` is the one measure iOS keeps honest.
 *
 * Shells read `var(--timon-vvh, 100dvh)`: before the first measure, or with
 * no `visualViewport`, they keep the `dvh` they always had.
 *
 * With the keyboard open, iOS does not move the page: it pans the visual
 * viewport down inside the (taller) layout viewport to keep the focused field
 * in view, which is `visualViewport.offsetTop`. A shell that only took the
 * height stays at the top of the layout viewport and the pan carries it out of
 * sight, composer included. `--timon-vvt` is that offset: shells shift by it so
 * their top edge sits on the visible top edge.
 */

export const VIEWPORT_HEIGHT_VAR = '--timon-vvh';
export const VIEWPORT_TOP_VAR = '--timon-vvt';

/** The slice of `VisualViewport` the measure reads. */
export interface VisualViewportLike {
  height: number;
  scale: number;
  offsetTop: number;
}

/**
 * Height to paint on, or null to leave the variable alone.
 *
 * A pinch-zoom shrinks `visualViewport.height` by the zoom factor without the
 * layout changing: following it would collapse the shell while the user looks
 * at a magnified page, so a zoomed viewport is not a measure.
 */
export function visibleViewportHeight(vv: VisualViewportLike | null | undefined): number | null {
  if (!vv) return null;
  if (!Number.isFinite(vv.height) || vv.height <= 0) return null;
  if (Math.abs(vv.scale - 1) > 0.01) return null;
  return Math.round(vv.height);
}

/** Pan of the visual viewport inside the layout viewport, in px (0 when none). */
export function viewportOffsetTop(vv: VisualViewportLike | null | undefined): number {
  if (!vv || !Number.isFinite(vv.offsetTop) || vv.offsetTop <= 0) return 0;
  return Math.round(vv.offsetTop);
}

/**
 * Writes `--timon-vvh` and `--timon-vvt` on `root` now and on every viewport change; returns the
 * stop function, which also removes the variables so `dvh` takes over again.
 */
export function trackViewportHeight(
  root: HTMLElement,
  vv: (VisualViewportLike & EventTarget) | null | undefined,
  win: EventTarget,
): () => void {
  if (!vv) return () => {};
  const write = () => {
    const height = visibleViewportHeight(vv);
    if (height === null) return;
    root.style.setProperty(VIEWPORT_HEIGHT_VAR, `${height}px`);
    root.style.setProperty(VIEWPORT_TOP_VAR, `${viewportOffsetTop(vv)}px`);
  };
  write();
  vv.addEventListener('resize', write);
  // The keyboard pans the visual viewport without resizing it again.
  vv.addEventListener('scroll', write);
  // Rotation changes the height without always firing a visualViewport resize.
  win.addEventListener('orientationchange', write);
  win.addEventListener('resize', write);
  return () => {
    vv.removeEventListener('resize', write);
    vv.removeEventListener('scroll', write);
    win.removeEventListener('orientationchange', write);
    win.removeEventListener('resize', write);
    root.style.removeProperty(VIEWPORT_HEIGHT_VAR);
    root.style.removeProperty(VIEWPORT_TOP_VAR);
  };
}
