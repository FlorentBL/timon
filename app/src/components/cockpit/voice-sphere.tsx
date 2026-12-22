'use client';

import { useEffect, useRef, useState } from 'react';

import {
  airOf,
  looksAlike,
  loudnessDb,
  restingMotion,
  stepMotion,
  type Heard,
} from '@/lib/voice-sphere-motion';
import { derivePalettes, isLightSurface, type VoiceSpherePalettes, type VoiceSphereState } from '@/lib/voice-sphere-palette';
import { sphereMeter } from '@/lib/voice-sphere-meter';
import { createPace, type Image } from '@/lib/voice-sphere-pace';
import { PIXEL_RATIOS } from '@/lib/voice-sphere-quality';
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

/** Tells the meter what blocks the page meanwhile, where the browser knows. */
function watchLongTasks(): () => void {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return () => {};
  const observer = new PerformanceObserver((list) => {
    for (const task of list.getEntries()) sphereMeter.longTask(task.duration);
  });
  observer.observe({ type: 'longtask' });
  sphereMeter.watching();
  return () => observer.disconnect();
}

/** The star of a voice conversation: it lives on the sound it is given.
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
   *  back, a plain sun holds the place. */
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
      return; // No WebGL here: the plain sun stays.
    }
    const { canvas } = scene;
    host.appendChild(canvas);
    scene.setPaper(onLightPage());

    const stillness = window.matchMedia('(prefers-reduced-motion: reduce)');
    const listen = createEar();
    const pace = createPace(Math.max(0, lastRung - 1));
    lastRung = pace.rung;

    let raf = 0;
    let lastListened: AnalyserNode | null = null;
    let motion = restingMotion(stateRef.current);
    let stale = true;
    let shown = true;
    let lost = false;
    let sized = false;

    const fit = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      sized = width > 0 && height > 0;
      if (!sized) return;
      scene.resize(width, height, PIXEL_RATIOS[pace.rung]!);
      stale = true;
    };

    const draw = (image: Image) => {
      const startedAt = performance.now();
      const current = stateRef.current;
      if (image.lowered) {
        lastRung = pace.rung;
        fit();
      }
      sphereMeter.image({ ...image, rung: pace.rung, frameMs: pace.frameMs });
      if (analyserRef.current !== lastListened) {
        // Another voice, another loudness: the last one is no reference.
        lastListened = analyserRef.current;
        motion = { ...motion, referenceDb: restingMotion(current).referenceDb };
      }
      const reduced = stillness.matches;
      const before = motion;
      motion = stepMotion(motion, { state: current, heard: listen(lastListened), reduced }, image.elapsedMs);

      // With reduced motion nothing travels: an image like the last is not drawn.
      const still = reduced && !stale && scene.settled() && looksAlike(motion, before);
      if (still) return;
      scene.draw(motion, palettes[current], image.elapsedMs);
      stale = false;
      setDrawn(true);
      sphereMeter.drawn(performance.now() - startedAt);
    };

    const tick = (now: number) => {
      raf = window.requestAnimationFrame(tick);
      if (!sized) {
        pace.rest();
        return;
      }
      const image = pace.tick(now);
      if (image) draw(image);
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
        pace.rest();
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
      pace.warmUp();
      fit();
      scene.prepare();
      sync();
    };
    const sizes = new ResizeObserver(fit);
    const sight = new IntersectionObserver((entries) => {
      shown = entries.at(-1)?.isIntersecting ?? true;
      sync();
    });

    fit();
    scene.prepare();
    sync();
    const unwatch = watchLongTasks();
    sizes.observe(host);
    sight.observe(host);
    window.addEventListener('timon:theme-painted', onThemePainted);
    document.addEventListener('visibilitychange', sync);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    return () => {
      stop();
      unwatch();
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
          'absolute inset-[34%] rounded-full bg-[radial-gradient(closest-side,white_35%,hsl(var(--primary))_92%)]',
          'shadow-[0_0_2.5rem_0.4rem_hsl(var(--primary)/0.6)] transition-opacity duration-300',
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
