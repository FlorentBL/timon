/**
 * Who is making sound right now, read from the audio levels, and what the
 * voice sphere shows for it. Transcripts arrive too late for that: the sphere
 * answers the microphone and the speaker themselves.
 */
import type { VoiceSphereState } from '../voice-sphere-palette';

type Gate = { open: boolean; loudSince: number | null; quietSince: number | null };

/** Opens past `on` held for `attackMs`, closes under `off` held for `releaseMs`. */
type GateRule = { on: number; off: number; attackMs: number; releaseMs: number };

const USER: GateRule = { on: 0.035, off: 0.018, attackMs: 150, releaseMs: 600 };
/** While the voice plays, what is left of it in the microphone must not pass
 *  for the user: it takes a louder sound to cut in. */
const USER_OVER_VOICE: GateRule = { ...USER, on: 0.07, off: 0.035 };
/** The remote track is digital silence between words: no need to wait. */
const VOICE: GateRule = { on: 0.01, off: 0.004, attackMs: 0, releaseMs: 500 };

const SHUT: Gate = { open: false, loudSince: null, quietSince: null };

export type Activity = { user: Gate; voice: Gate };

export const QUIET: Activity = { user: SHUT, voice: SHUT };

/** Loudness of one time-domain frame of an `AnalyserNode`, 0 to 1. */
export function levelOf(samples: Uint8Array): number {
  let sum = 0;
  for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
  return samples.length > 0 ? Math.sqrt(sum / samples.length) : 0;
}

function stepGate(gate: Gate, level: number, now: number, rule: GateRule): Gate {
  if (gate.open) {
    if (level >= rule.off) return { ...gate, quietSince: null };
    const quietSince = gate.quietSince ?? now;
    return now - quietSince >= rule.releaseMs ? SHUT : { ...gate, quietSince };
  }
  // A dip between the two thresholds is a syllable, not a silence.
  if (level < rule.off || (gate.loudSince === null && level < rule.on)) return SHUT;
  const loudSince = gate.loudSince ?? now;
  return { open: now - loudSince >= rule.attackMs, loudSince, quietSince: null };
}

export function stepActivity(activity: Activity, levels: { mic: number; remote: number }, now: number): Activity {
  const voice = stepGate(activity.voice, levels.remote, now, VOICE);
  return { voice, user: stepGate(activity.user, levels.mic, now, voice.open ? USER_OVER_VOICE : USER) };
}

/** The user wins over everything: talking must always be seen. `hear` names the
 *  audio the sphere moves to. */
export function sphereLook(input: { userTalking: boolean; voiceAudible: boolean; waiting: boolean }): {
  state: VoiceSphereState;
  hear: 'mic' | 'remote';
} {
  if (input.userTalking) return { state: 'listening', hear: 'mic' };
  if (input.voiceAudible) return { state: 'speaking', hear: 'remote' };
  return { state: input.waiting ? 'thinking' : 'listening', hear: 'mic' };
}
