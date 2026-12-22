/**
 * The device side of a voice call: playing the voice, keeping a phone awake,
 * and saying why nothing is heard when nothing is.
 *
 * A phone has no console, so what goes wrong is described in a report that
 * carries numbers and fixed words only, never anything said.
 */

import { sphereMeter, type SphereReport } from '../voice-sphere-meter';

export type PlaybackVerdict = 'nothing_received' | 'received_not_played' | 'played';

/** Android names its call routes with these words; any other label stays private. */
export type AudioRoute = 'default' | 'speakerphone' | 'earpiece' | 'wired' | 'bluetooth' | 'usb' | 'other';

export type PlaybackReport = {
  when: 'anomaly' | 'end';
  source: 'api_key' | 'codex';
  verdict: PlaybackVerdict;
  /** Why the player refused to start, if it did. */
  refusal: 'NotAllowedError' | 'NotSupportedError' | 'other' | null;
  /** The voice's track reached the player. */
  attached: boolean;
  paused: boolean;
  muted: boolean;
  /** Volume of the player at zero. */
  silenced: boolean;
  readyState: number;
  /** The player's clock moves. */
  advancing: boolean;
  /** The network delivers no sample for the voice's track. */
  trackMuted: boolean;
  bytes: number;
  energy: number | null;
  /** The voice sent a transcript: it did speak. */
  spoke: boolean;
  /** The "tap to hear" action was offered at some point. */
  blocked: boolean;
  seconds: number;
  mic: AudioRoute;
  inputs: AudioRoute[];
  sink: 'default' | 'chosen';
  visibility: 'visible' | 'hidden';
  /** How the sphere ran on this device; null when it never drew. */
  sphere: SphereReport | null;
};

export type VoiceElement = {
  autoplay: boolean;
  srcObject: unknown;
  readonly paused: boolean;
  muted: boolean;
  volume: number;
  readonly readyState: number;
  readonly currentTime: number;
  sinkId?: string;
  play(): Promise<void>;
};

/** The parts of `navigator` a call asks about; each may be missing. */
export type CallNavigator = {
  wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
  /** Safari: which kind of audio the page is doing. */
  audioSession?: { type: string };
  mediaDevices?: { enumerateDevices?(): Promise<Array<{ kind: string; label: string }>> };
};

export type StatsReport = { forEach(run: (stat: unknown) => void): void };

/** Sum of the squared level over time: below this, only silence has arrived. */
const AUDIBLE_ENERGY = 0.001;
/** Looks in a row before a quiet player is called stuck. */
const STUCK_LOOKS = 2;
/** Looks in a row, after the voice spoke, before "nothing received" is told. */
const DEAF_LOOKS = 4;

export function inboundAudio(report: StatsReport): { bytes: number; energy: number | null } {
  let bytes = 0;
  let energy: number | null = null;
  report.forEach((entry) => {
    const stat = entry as { type?: string; kind?: string; mediaType?: string; bytesReceived?: unknown; totalAudioEnergy?: unknown };
    if (stat.type !== 'inbound-rtp' || (stat.kind ?? stat.mediaType) !== 'audio') return;
    if (typeof stat.bytesReceived === 'number') bytes += stat.bytesReceived;
    if (typeof stat.totalAudioEnergy === 'number') energy = (energy ?? 0) + stat.totalAudioEnergy;
  });
  return { bytes, energy };
}

export function routeName(label: string): AudioRoute {
  const name = label.trim().toLowerCase();
  if (!name || name === 'default' || name.startsWith('default - ')) return 'default';
  if (name === 'speakerphone') return 'speakerphone';
  if (name === 'headset earpiece') return 'earpiece';
  if (name === 'wired headset') return 'wired';
  if (name === 'bluetooth headset') return 'bluetooth';
  if (name === 'usb audio') return 'usb';
  return 'other';
}

function refusalName(error: unknown): PlaybackReport['refusal'] {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError' || name === 'NotSupportedError') return name;
  // A new source interrupts the play in progress: nobody refused anything.
  return name === 'AbortError' ? null : 'other';
}

export function openCallDevice(opts: {
  element: VoiceElement;
  navigator: CallNavigator;
  source: PlaybackReport['source'];
  /** The "tap to hear" action must be shown, or no longer. */
  onBlocked: (blocked: boolean) => void;
  send: (report: PlaybackReport) => void;
  visible?: () => boolean;
  now?: () => number;
  sphere?: { begin(): void; read(): SphereReport | null };
}) {
  const { element, navigator: device, source } = opts;
  const visible = opts.visible ?? (() => true);
  const now = opts.now ?? Date.now;
  const sphere = opts.sphere ?? sphereMeter;
  sphere.begin();
  const openedAt = now();

  let closed = false;
  let attached = false;
  let refusal: PlaybackReport['refusal'] = null;
  let spoke = false;
  let blocked = false;
  let everBlocked = false;
  let reported = false;
  let stuck = 0;
  let deaf = 0;
  let clock = 0;
  let last = { bytes: 0, energy: null as number | null, trackMuted: false, advancing: false };
  let micRoute: AudioRoute = 'default';
  let inputs: AudioRoute[] = [];

  let wakeLock: { release(): Promise<void> } | null = null;
  const keepAwake = () => {
    device.wakeLock?.request('screen').then((held) => {
      if (closed) void held.release().catch(() => {});
      else wakeLock = held;
    }).catch(() => { /* a battery saver may refuse: the call goes on */ });
  };

  let sessionBefore: string | null = null;
  if (device.audioSession) {
    try {
      sessionBefore = device.audioSession.type;
      device.audioSession.type = 'play-and-record';
    } catch { sessionBefore = null; }
  }

  const heard = () => last.bytes > 0 && (last.energy === null || last.energy > AUDIBLE_ENERGY);
  const playing = () => !refusal && !element.paused && !element.muted && element.volume > 0 && last.advancing;

  const report = (when: PlaybackReport['when']): PlaybackReport => ({
    when,
    source,
    verdict: !heard() ? 'nothing_received' : playing() ? 'played' : 'received_not_played',
    refusal,
    attached,
    paused: element.paused,
    muted: element.muted,
    silenced: element.volume === 0,
    readyState: element.readyState,
    advancing: last.advancing,
    trackMuted: last.trackMuted,
    bytes: Math.round(last.bytes),
    energy: last.energy,
    spoke,
    blocked: everBlocked,
    seconds: Math.round((now() - openedAt) / 1_000),
    mic: micRoute,
    inputs,
    sink: element.sinkId ? 'chosen' : 'default',
    visibility: visible() ? 'visible' : 'hidden',
    sphere: sphere.read(),
  });

  const setBlocked = (value: boolean) => {
    if (value) everBlocked = true;
    if (value === blocked) return;
    blocked = value;
    opts.onBlocked(value);
  };

  /** One line, at the first thing that goes wrong. */
  const tell = () => {
    if (reported) return;
    reported = true;
    const line = report('anomaly');
    console.warn(`[gpt-live] playback: ${JSON.stringify(line)}`);
    opts.send(line);
  };

  const play = (): void => {
    element.play().then(() => {
      if (closed) return;
      refusal = null;
      stuck = 0;
      setBlocked(false);
    }, (error: unknown) => {
      if (closed) return;
      refusal = refusalName(error);
      if (!refusal) return;
      setBlocked(true);
      tell();
    });
  };

  // Still inside the click that starts the call, before anything is awaited: a
  // phone may only let a player run that a gesture has started. It has no
  // source yet, so this one play says nothing either way.
  element.autoplay = true;
  void element.play().catch(() => {});

  return {
    /** The microphone is open: which route the phone put it on. */
    listening(label: string): void {
      micRoute = routeName(label);
      keepAwake();
      device.mediaDevices?.enumerateDevices?.().then((devices) => {
        inputs = devices.filter((entry) => entry.kind === 'audioinput').map((entry) => routeName(entry.label)).slice(0, 12);
      }).catch(() => {});
    },
    attach(stream: unknown): void {
      attached = true;
      element.srcObject = stream;
      play();
    },
    voiceSpoke(): void {
      spoke = true;
    },
    /** Looks at what arrived and what the player does with it. */
    look(stats: StatsReport | null, trackMuted: boolean): void {
      if (closed || !attached) return;
      const inbound = stats ? inboundAudio(stats) : { bytes: last.bytes, energy: last.energy };
      last = { ...inbound, trackMuted, advancing: element.currentTime > clock };
      clock = element.currentTime;
      // A page in the background is throttled: what it shows then proves nothing.
      if (!visible()) return;
      stuck = element.paused || (heard() && !playing()) ? stuck + 1 : 0;
      deaf = spoke && !heard() ? deaf + 1 : 0;
      if (refusal || stuck >= STUCK_LOOKS) setBlocked(true);
      else if (stuck === 0) setBlocked(false);
      if (blocked || deaf >= DEAF_LOOKS) tell();
    },
    /** From a gesture, or when the page comes back. */
    resume(): void {
      if (attached) play();
    },
    /** The page is visible again: the screen lock was dropped with it. */
    back(): void {
      keepAwake();
      if (attached) play();
    },
    close(): void {
      if (closed) return;
      // The summary of a call that had sound to play, sent whatever happened:
      // "played but not heard" cannot be seen from the page.
      if (attached || spoke) opts.send(report('end'));
      closed = true;
      setBlocked(false);
      element.srcObject = null;
      void wakeLock?.release().catch(() => {});
      wakeLock = null;
      if (device.audioSession && sessionBefore !== null) {
        try { device.audioSession.type = sessionBefore; } catch { /* left as Safari has it */ }
      }
    },
  };
}

export type CallDevice = ReturnType<typeof openCallDevice>;

/** Writes the report in the daemon's log; `keepalive` outlives a closing page. */
export function sendPlaybackReport(report: PlaybackReport, fetcher: typeof fetch = fetch): void {
  void fetcher('/api/ui/gpt-live/diagnostics', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(report),
    keepalive: true,
  }).catch(() => { /* the line is in the console too */ });
}
