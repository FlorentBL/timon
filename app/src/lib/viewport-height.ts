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
 */

export const VIEWPORT_HEIGHT_VAR = '--timon-vvh';

/** The slice of `VisualViewport` the measure reads. */
export interface VisualViewportLike {
  height: number;
  scale: number;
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

/**
 * Writes `--timon-vvh` on `root` now and on every viewport change; returns the
 * stop function, which also removes the variable so `dvh` takes over again.
 */
export function trackViewportHeight(
  root: HTMLElement,
  vv: (VisualViewportLike & EventTarget) | null | undefined,
  win: EventTarget,
): () => void {
  if (!vv) return () => {};
  const write = () => {
    const height = visibleViewportHeight(vv);
    if (height !== null) root.style.setProperty(VIEWPORT_HEIGHT_VAR, `${height}px`);
  };
  write();
  vv.addEventListener('resize', write);
  // Rotation changes the height without always firing a visualViewport resize.
  win.addEventListener('orientationchange', write);
  win.addEventListener('resize', write);
  return () => {
    vv.removeEventListener('resize', write);
    win.removeEventListener('orientationchange', write);
    win.removeEventListener('resize', write);
    root.style.removeProperty(VIEWPORT_HEIGHT_VAR);
  };
}
