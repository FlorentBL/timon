'use client';

import { useEffect, useRef, useState } from 'react';

import {
  airOf,
  loudnessDb,
  restingMotion,
  stepMotion,
  type Heard,
} from '@/lib/voice-sphere-motion';
import { derivePalettes, isLightSurface, type VoiceSpherePalettes, type VoiceSphereState } from '@/lib/voice-sphere-palette';
import {
  FULL_FRAME_MS,
  frameBudget,
  governFrame,
  isFrameDue,
  qualityLadder,
  startGovernor,
  trackTick,
} from '@/lib/voice-sphere-quality';
import { createSphereScene, type SphereScene } from '@/lib/voice-sphere-scene';
import { cn } from '@/lib/utils';

export type { VoiceSphereState };

type Props = {
  state: VoiceSphereState;
  /** Analyser plugged into whoever is making sound; null if none could be
   *  opened, in which case the sphere pulses on a synthetic rhythm. */
  analyser: AnalyserNode | null;
};

/** The three state palettes, derived from the theme's `--primary` token
 *  (see `derivePalettes`). */
function resolvePalettes(): VoiceSpherePalettes {
  if (typeof document === 'undefined') return derivePalettes(null);
  return derivePalettes(getComputedStyle(document.documentElement).getPropertyValue('--primary'));
}

function onLightPage(): boolean {
  return isLightSurface(getComputedStyle(document.documentElement).getPropertyValue('--background'));
}

/** Reads an analyser with its own buffers, kept from one image to the next. */
function createEar(): (analyser: AnalyserNode | null) => Heard | null {
  let samples = new Float32Array(0);
  let spectrum = new Float32Array(0);
  return (analyser) => {
    // A suspended context answers with silence for ever: that is no measure.
    if (!analyser || analyser.context.state !== 'running') return null;
    if (samples.length !== analyser.fftSize) {
      samples = new Float32Array(analyser.fftSize);
      spectrum = new Float32Array(analyser.frequencyBinCount);
    }
    analyser.getFloatTimeDomainData(samples);
    analyser.getFloatFrequencyData(spectrum);
    return { db: loudnessDb(samples), air: airOf(spectrum, analyser.context.sampleRate) };
  };
}

/** Quality the last sphere of this page ended with. The next one starts a rung
 *  above: a slow phone is not made to stutter down the whole ladder again, and
 *  one bad moment is not held against it for ever. */
let lastRung = 0;

/** Ticks watched before the first image. They tell how fast this screen runs
 *  when nothing is drawn, and leave the shaders time to compile. */
const WARM_UP_TICKS = 10;

/** Audio-reactive "galactic" orb.
 *
 *  The visual state and the analyser are read through refs in the drawing
 *  loop: recreating the scene on every state change would recreate a WebGL
 *  context, and the browser caps their number (~16); on a cockpit left open
 *  for hours, rendering would end up lost. */
export default function VoiceSphere({ state, analyser }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<VoiceSphereState>(state);
  const analyserRef = useRef<AnalyserNode | null>(analyser);
  stateRef.current = state;
  analyserRef.current = analyser;
  /** Something is on the canvas. Until then, or once the GPU took its context
   *  back, a plain orb holds the place. */
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    // Mutable on purpose: a theme swap rewrites it in place and the colours of
    // the orb travel to the new ones, with no scene to rebuild.
    const palettes = resolvePalettes();
    let scene: SphereScene;
    try {
      scene = createSphereScene(palettes[stateRef.current]);
    } catch {
      return; // No WebGL here: the plain orb stays.
    }
    const { canvas } = scene;
    host.appendChild(canvas);
    scene.setPaper(onLightPage());

    const stillness = window.matchMedia('(prefers-reduced-motion: reduce)');
    const listen = createEar();
    let ladder = qualityLadder(window.devicePixelRatio);
    let governor = startGovernor(Math.min(ladder.length - 1, Math.max(0, lastRung - 1)));
    lastRung = governor.rung;

    let raf = 0;
    let lastTick: number | null = null;
    let tickMs = 1000;
    let warmUp: number[] = [];
    /** Pace of the bare screen: a display capped at 30 is not a slow GPU. */
    let screenMs = FULL_FRAME_MS;
    let lastDrawn: number | null = null;
    let lastBudget = 0;
    let shownState = stateRef.current;
    let changedAt = 0;
    let lastListened: AnalyserNode | null = null;
    let motion = restingMotion(shownState);
    let stale = true;
    let shown = true;
    let lost = false;
    let sized = false;

    const fit = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      sized = width > 0 && height > 0;
      if (!sized) return;
      scene.resize(width, height, ladder[governor.rung]!);
      stale = true;
    };

    const draw = (now: number) => {
      const elapsed = lastDrawn === null ? 0 : now - lastDrawn;
      const current = stateRef.current;
      if (current !== shownState) {
        shownState = current;
        changedAt = now;
      }
      if (analyserRef.current !== lastListened) {
        // Another voice, another loudness: the last one is no reference.
        lastListened = analyserRef.current;
        motion = { ...motion, referenceDb: restingMotion(current).referenceDb };
      }
      const reduced = stillness.matches;
      const before = motion;
      motion = stepMotion(motion, { state: current, heard: listen(lastListened), reduced }, elapsed);
      const budget = frameBudget({ state: current, level: motion.level, sinceChangeMs: now - changedAt });

      if (lastDrawn !== null && budget === lastBudget) {
        const next = governFrame(governor, { elapsedMs: elapsed, allowedMs: Math.max(budget, screenMs) }, ladder.length);
        const lowered = next.rung !== governor.rung;
        governor = next;
        if (lowered) {
          lastRung = next.rung;
          fit();
        }
      }
      lastDrawn = now;
      lastBudget = budget;

      // With reduced motion nothing travels: an image like the last is not drawn.
      const still = reduced && !stale && scene.settled()
        && Math.abs(motion.level - before.level) < 0.0005 && Math.abs(motion.grain - before.grain) < 0.0005;
      if (still) return;
      scene.draw(motion, palettes[current], elapsed);
      stale = false;
      setDrawn(true);
    };

    const tick = (now: number) => {
      raf = window.requestAnimationFrame(tick);
      const elapsed = lastTick === null ? null : now - lastTick;
      lastTick = now;
      if (elapsed !== null && elapsed > 0) tickMs = trackTick(tickMs, elapsed);
      if (warmUp.length < WARM_UP_TICKS) {
        if (elapsed !== null) warmUp.push(elapsed);
        if (warmUp.length === WARM_UP_TICKS) {
          const sorted = [...warmUp].sort((a, b) => a - b);
          // The faster ticks: opening a call keeps the page busy.
          screenMs = Math.min(50, Math.max(FULL_FRAME_MS, sorted[2]!));
        }
        return;
      }
      if (!sized) return;
      const budget = frameBudget({
        state: stateRef.current,
        level: motion.level,
        sinceChangeMs: stateRef.current === shownState ? now - changedAt : 0,
      });
      if (lastDrawn !== null && !isFrameDue(now - lastDrawn, budget, tickMs)) return;
      draw(now);
    };

    const stop = () => {
      window.cancelAnimationFrame(raf);
      raf = 0;
    };
    /** Runs only while there is someone to see it. */
    const sync = () => {
      const run = shown && !lost && !document.hidden;
      if (!run) stop();
      else if (raf === 0) {
        // The time spent away is not motion to catch up with.
        lastTick = null;
        lastDrawn = null;
        stale = true;
        raf = window.requestAnimationFrame(tick);
      }
    };

    const onThemePainted = () => {
      Object.assign(palettes, resolvePalettes());
      scene.setPaper(onLightPage());
      stale = true;
    };
    const onLost = (event: Event) => {
      // Without this the browser never gives the context back.
      event.preventDefault();
      lost = true;
      setDrawn(false);
      sync();
    };
    const onRestored = () => {
      lost = false;
      warmUp = [];
      fit();
      scene.prepare();
      sync();
    };
    const sizes = new ResizeObserver(() => {
      // The window may have moved to a screen of another density.
      ladder = qualityLadder(window.devicePixelRatio);
      governor = { ...governor, rung: Math.min(governor.rung, ladder.length - 1) };
      fit();
    });
    const sight = new IntersectionObserver((entries) => {
      shown = entries.at(-1)?.isIntersecting ?? true;
      sync();
    });

    fit();
    scene.prepare();
    sync();
    sizes.observe(host);
    sight.observe(host);
    window.addEventListener('timon:theme-painted', onThemePainted);
    document.addEventListener('visibilitychange', sync);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    return () => {
      stop();
      sizes.disconnect();
      sight.disconnect();
      window.removeEventListener('timon:theme-painted', onThemePainted);
      document.removeEventListener('visibilitychange', sync);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      scene.dispose();
      setDrawn(false);
    };
  }, []);

  return (
    <div className="relative size-full" aria-hidden>
      <div
        className={cn(
          'absolute inset-[32%] rounded-full bg-[radial-gradient(circle_at_40%_35%,hsl(var(--primary)),hsl(var(--primary)/0.55))]',
          'shadow-[0_0_2.5rem_hsl(var(--primary)/0.55)] transition-opacity duration-300',
          drawn && 'opacity-0',
        )}
      />
      <div
        ref={hostRef}
        className={cn('absolute inset-0 transition-opacity duration-300', !drawn && 'opacity-0')}
      />
    </div>
  );
}
