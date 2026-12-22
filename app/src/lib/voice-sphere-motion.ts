/**
 * How the voice sphere moves: what it hears, and how that turns into motion.
 * Pure, and written in elapsed time rather than in frames, so that a phone at
 * 30 images a second shows the same movement as a screen at 120.
 */
import type { VoiceSphereState } from './voice-sphere-palette';

/** What one look at the sound gives. */
export type Heard = {
  /** Loudness in dBFS; `SILENCE_DB` for digital silence. */
  db: number;
  /** Share of the energy in the hiss of consonants, 0 to 1. */
  air: number;
};

export const SILENCE_DB = -100;

/** Window read from the analyser: about 40 ms at 48 kHz, long enough to hold
 *  several periods of the lowest voice. A shorter one catches the wave at a
 *  random phase and makes the sphere tremble on a held vowel. */
export const SPHERE_FFT_SIZE = 2048;

export function loudnessDb(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  if (samples.length === 0 || sum === 0) return SILENCE_DB;
  return Math.max(SILENCE_DB, 10 * Math.log10(sum / samples.length));
}

/** Share of the voice's energy above 2.5 kHz, from the analyser's spectrum in dB. */
export function airOf(spectrumDb: Float32Array, sampleRate: number): number {
  const hzPerBin = sampleRate / 2 / Math.max(1, spectrumDb.length);
  let all = 0;
  let high = 0;
  const last = Math.min(spectrumDb.length - 1, Math.floor(9000 / hzPerBin));
  for (let i = Math.max(1, Math.ceil(90 / hzPerBin)); i <= last; i += 1) {
    const power = 10 ** ((spectrumDb[i] ?? SILENCE_DB) / 10);
    all += power;
    if (i * hzPerBin > 2500) high += power;
  }
  return all > 0 ? high / all : 0;
}

/** Moves `current` toward `target` over `elapsedMs`: the same place after the
 *  same time, however many steps it took. `tauMs` covers 63 % of the way. */
export function ease(current: number, target: number, elapsedMs: number, tauMs: number): number {
  return target + (current - target) * Math.exp(-elapsedMs / tauMs);
}

/** `ease` with one pace to rise and another to fall. */
export function follow(current: number, target: number, elapsedMs: number, pace: { up: number; down: number }): number {
  return ease(current, target, elapsedMs, target > current ? pace.up : pace.down);
}

/** The light answers a syllable at once; the body is heavier and trails it. */
const LEVEL_PACE = { up: 38, down: 240 };
const SWELL_PACE = { up: 95, down: 420 };
const AIR_PACE = { up: 30, down: 160 };

/** Loudest recent sound, against which the level is read: a soft voice and a
 *  loud one both use the whole range of the sphere. Its floor keeps the noise
 *  of a quiet room at zero. */
const REFERENCE_FLOOR_DB = -24;
const REFERENCE_CEILING_DB = -8;
const REFERENCE_PACE = { up: 350, down: 9000 };
const RANGE_DB = 24;

export function levelFromDb(db: number, referenceDb: number): number {
  const x = (db - (referenceDb - RANGE_DB)) / RANGE_DB;
  return Math.min(1, Math.max(0, x)) ** 1.35;
}

const wave = (seconds: number, hz: number, phase = 0) => 0.5 + 0.5 * Math.sin(2 * Math.PI * (hz * seconds + phase));

/** The level when nothing can be measured. An inert sphere reads as a crash. */
export function syntheticLevel(state: VoiceSphereState, seconds: number): number {
  if (state === 'speaking') {
    // Syllables, some stressed, grouped in phrases that never quite repeat.
    const syllable = wave(seconds, 3.7) * (0.55 + 0.45 * wave(seconds, 1.3, 0.2));
    return 0.12 + 0.78 * syllable * (0.35 + 0.65 * wave(seconds, 0.31, 0.4));
  }
  if (state === 'thinking') return heartbeat(seconds);
  return 0.06 + 0.1 * wave(seconds, 0.27);
}

/** Thinking: a held-in energy that gathers and lets go. */
function heartbeat(seconds: number): number {
  return 0.12 + 0.2 * wave(seconds, 0.8) ** 3 + 0.05 * wave(seconds, 0.23);
}

/** Character of each state; everything in it is eased into. */
type Pose = {
  /** Size of the star at rest. */
  body: number;
  /** How fast its surface churns, at rest and per level. */
  churn: number;
  churnGain: number;
  /** Spread of the comets' orbits. */
  orbits: number;
  /** Light spilled around the star, at rest and per level. */
  shine: number;
  shineGain: number;
  /** Which way its light travels: 1 sends it out, a voice that speaks; below
   *  zero draws it in, a star that listens. */
  push: number;
  /** How much the crown winds into a spiral: energy held and turned over. */
  twist: number;
};

const POSES: Record<VoiceSphereState, Pose> = {
  listening: { body: 0.95, churn: 0.28, churnGain: 0.7, orbits: 1, shine: 0.5, shineGain: 0.6, push: -0.55, twist: 0 },
  speaking: { body: 1.04, churn: 0.42, churnGain: 1, orbits: 1.05, shine: 0.75, shineGain: 0.75, push: 1, twist: 0 },
  thinking: { body: 0.84, churn: 0.8, churnGain: 0.4, orbits: 0.8, shine: 0.45, shineGain: 0.6, push: -0.3, twist: 1 },
};

const POSE_TAU_MS = 260;
/** The orbits open and close much slower than the star changes: a comet that
 *  is moved across reads as one that speeds up. */
const ORBITS_TAU_MS = 1100;

/** Way made along the orbits in a second. One pace for a whole call: a comet
 *  that follows the voice seems to stutter at every sentence. */
const ORBIT_PACE = 0.32;

export type Motion = Pose & {
  level: number;
  swell: number;
  air: number;
  referenceDb: number;
  /** Position in the noise. Accumulated, so a change of speed never makes it
   *  jump. */
  flow: number;
  /** Position along the orbits, which the sound never touches. */
  orbit: number;
  /** Way made by the light, outward or inward. */
  drift: number;
  seconds: number;
  /** Time the last image took, to tell a hitch from a slow device. */
  gapMs: number;
};

export function restingMotion(state: VoiceSphereState): Motion {
  return { ...POSES[state], level: 0, swell: 0, air: 0, referenceDb: REFERENCE_FLOOR_DB, flow: 0, orbit: 0, drift: 0, seconds: 0, gapMs: 0 };
}

/** The most one image moves after others that came in time: what a hitch took
 *  is dropped, or everything would leap when it ends. */
const HITCH_STEP_MS = 100;
/** And the most any image moves. */
const LONGEST_STEP_MS = 1000;

/** The time an image stands for. A device that is slow image after image is
 *  given all of it, or its comets would crawl. */
export function stepMs(elapsedMs: number, previousMs: number): number {
  return Math.min(Math.max(0, elapsedMs), Math.max(HITCH_STEP_MS, previousMs * 1.5), LONGEST_STEP_MS);
}

export type MotionInput = {
  state: VoiceSphereState;
  /** Null when no analyser can be read: the sphere then keeps its own rhythm. */
  heard: Heard | null;
  /** `prefers-reduced-motion`: only the light answers, softly; nothing travels. */
  reduced: boolean;
};

export function stepMotion(motion: Motion, input: MotionInput, elapsedMs: number): Motion {
  const dt = stepMs(elapsedMs, motion.gapMs);
  const { state, heard, reduced } = input;
  const seconds = motion.seconds + dt / 1000;
  const pose = POSES[state];

  let referenceDb = motion.referenceDb;
  let target: number;
  if (heard) {
    const loudest = Math.min(REFERENCE_CEILING_DB, Math.max(REFERENCE_FLOOR_DB, heard.db));
    referenceDb = follow(referenceDb, loudest, dt, REFERENCE_PACE);
    target = levelFromDb(heard.db, referenceDb);
    // What is heard while the agent works is not speech: it colours the beat.
    if (state === 'thinking') target = Math.max(reduced ? 0.2 : heartbeat(seconds), target * 0.7);
  } else {
    target = reduced ? 0.2 : syntheticLevel(state, seconds);
  }

  const slow = reduced ? 5 : 1;
  const level = follow(motion.level, target, dt, { up: LEVEL_PACE.up * slow, down: LEVEL_PACE.down * slow });
  const swell = reduced ? 0 : follow(motion.swell, target, dt, SWELL_PACE);
  const air = reduced ? 0 : follow(motion.air, (heard?.air ?? 0) * target, dt, AIR_PACE);
  const churn = ease(motion.churn, pose.churn, dt, POSE_TAU_MS);
  const churnGain = ease(motion.churnGain, pose.churnGain, dt, POSE_TAU_MS);
  const travelled = reduced ? 0 : (dt / 1000) * (churn + churnGain * swell);
  const push = ease(motion.push, pose.push, dt, POSE_TAU_MS);
  return {
    body: ease(motion.body, pose.body, dt, POSE_TAU_MS),
    orbits: ease(motion.orbits, pose.orbits, dt, ORBITS_TAU_MS),
    shine: ease(motion.shine, pose.shine, dt, POSE_TAU_MS),
    shineGain: ease(motion.shineGain, pose.shineGain, dt, POSE_TAU_MS),
    twist: ease(motion.twist, pose.twist, dt, POSE_TAU_MS),
    push,
    churn,
    churnGain,
    level,
    swell,
    air,
    referenceDb,
    flow: motion.flow + travelled,
    orbit: motion.orbit + (reduced ? 0 : (dt / 1000) * ORBIT_PACE),
    drift: motion.drift + (reduced ? 0 : (dt / 1000) * push * (0.22 + 0.85 * swell)),
    seconds,
    gapMs: elapsedMs,
  };
}

/** Whether two motions would give the same image, colours aside. */
export function looksAlike(a: Motion, b: Motion): boolean {
  return Math.abs(a.level - b.level) < 0.0005 && Math.abs(a.body - b.body) < 0.0005
    && Math.abs(a.twist - b.twist) < 0.0005 && Math.abs(a.orbits - b.orbits) < 0.0005
    && a.flow === b.flow && a.swell === b.swell;
}
