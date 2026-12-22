'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { getLocale, t } from '@/lib/i18n';
import { settingsPath } from '@/lib/settings-path';
import { apiErrorMessage } from '@/lib/api-error';
import {
  alreadyAsked, appendFragment, closeIdle, emptyTranscript, flushAll, isSpeaking, journalAnchored, startRelay, takeDelegation,
  type Step, type VoiceTranscript, type VoiceTurn,
} from './bridge';
import { openCallDevice, sendPlaybackReport, type CallDevice, type CallNavigator } from './call-device';
import { endCodexCall, expectCodexAnswer, sayInCodexCall, setCodexHidden, startCodexCall, watchCodexCall } from './codex-call';
import { createDelegationGate, readChannelEvent } from './events';
import { missionFacts, type VoiceFacts } from './facts';
import { isNoiseOnly } from './noises';
import { turnsChange } from './thread';

export type GptLiveState = 'idle' | 'connecting' | 'live' | 'closing';

/** Who opens the session: the API key of the vault, or the Codex CLI's sign-in. */
export type GptLiveSource = 'api_key' | 'codex';

/** Left to the data channel to announce a delegation before the daemon's word is taken. */
const DAEMON_DELEGATION_GRACE_MS = 1_500;
/** Left to the daemon to say why a Codex session closed. */
const CODEX_REASON_MS = 1_500;
const NOTHING_HEARD = 'No request was transcribed. Ask the user to repeat.';
/** A Codex session takes a history ending on the user as a question to answer. */
const CODEX_OPENING = 'The messages you start with are the written history of this chat, already handled. Do not greet, answer or act on them: stay silent until the user speaks.';
const CODEX_HANDLED: LiveHistoryMessage = { role: 'assistant', text: '(Handled in the chat. Waiting for the user to speak.)' };

/** Past this, the session answer never came: better to say so than to hang. */
const ICE_TIMEOUT_MS = 10_000;
/** `session.close` drains pending work before `session.closed`; not forever. */
const CLOSE_TIMEOUT_MS = 15_000;
/** How often silent turns are checked for closing. */
const IDLE_TICK_MS = 300;
/** How often the player is checked against what arrives from the network. */
const PLAYBACK_TICK_MS = 1_000;

/** A chat message offered to GPT-Live as startup context. */
export type LiveHistoryMessage = { role: 'user' | 'assistant'; text: string };

export type LiveDelegation = {
  id: string;
  request: string;
  context: string;
  /** Turns folded into the request, whose live bubbles must go. */
  consumed: VoiceTurn[];
  /** Voice turns said over the request: their bubbles go after its message. */
  over: VoiceTurn[];
};

/** Turns on screen right now. The user's sentence is not one of them while
 *  they say it: its bubble appears whole, once it is over. */
export type LiveTurns = { visible: VoiceTurn[]; speaking: boolean };

const NO_TURNS: LiveTurns = { visible: [], speaking: false };

function liveTurns(state: VoiceTranscript, now = Date.now()): LiveTurns {
  const voice = state.open.voice && !state.open.voice.hidden ? [state.open.voice] : [];
  return { visible: [...state.held, ...voice], speaking: isSpeaking(state, now) };
}

/** The player of the voice, kept from one call to the next. */
function newVoicePlayer(): HTMLAudioElement {
  const element = new Audio();
  element.setAttribute?.('playsinline', '');
  // Some phones only play an element that belongs to the page.
  if (typeof HTMLElement !== 'undefined' && element instanceof HTMLElement) document.body.append(element);
  return element;
}

function newTurnId(): string {
  return `v_${crypto.randomUUID().replace(/-/g, '')}`;
}

/**
 * Why a voice session did not start. The settings cases keep this screen's
 * own sentences, which name where to fix them; any other code reads its
 * translated route error. The kebab-case codes are an older daemon's.
 */
export function sessionError(body: unknown, status: number): string {
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  if (code === 'gpt_live_disabled' || code === 'disabled') return t('gptLive.errorDisabled', { settingsPath: settingsPath('interface', 'voice') });
  if (code === 'gpt_live_no_key' || code === 'no-key') return t('gptLive.errorNoKey', { settingsPath: settingsPath('interface', 'voice') });
  if (code === 'gpt_live_bad_key' || code === 'bad-key') return t('gptLive.errorBadKey');
  if (code === 'gpt_live_rate_limited' || code === 'rate-limited') return t('gptLive.errorRateLimited');
  return t('gptLive.errorGeneric', { detail: apiErrorMessage(body, { status }) });
}

async function waitForIce(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      peer.removeEventListener('icegatheringstatechange', onState);
      reject(new Error('ICE gathering timed out'));
    }, ICE_TIMEOUT_MS);
    function onState(): void {
      if (peer.iceGatheringState !== 'complete') return;
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', onState);
      resolve();
    }
    peer.addEventListener('icegatheringstatechange', onState);
  });
}

/**
 * A GPT-Live voice session over WebRTC, in client delegation.
 *
 * Audio goes browser ↔ OpenAI directly. With an API key the daemon only trades
 * the SDP offer (it holds the key); through Codex it also holds the call, so
 * answers and the hang-up go to it rather than on the data channel
 * (`codex-call.ts`). Both transcripts are grouped into turns (`bridge.ts`):
 * `turns` feeds the live bubbles, `onJournal` receives each
 * settled turn to write into the mission, and `onDelegation` the request
 * rebuilt when GPT-Live hands a turn over. `reply` returns the agent's answer
 * for GPT-Live to say; `inform` hands it an answer it never asked for. Through
 * Codex, `expect` names the mission of a delegation so the daemon can bring its
 * answer if this page is frozen. What
 * GPT-Live says next is that written answer read aloud: its turns are marked
 * `relay` until the user speaks again.
 */
export function useGptLive(opts: {
  /** A promise, when given, settles once the request is in the thread. */
  onDelegation: (delegation: LiveDelegation) => void | Promise<void>;
  onJournal: (turns: VoiceTurn[]) => void;
  /** The visible turns changed. Called along with the update of `turns`, so a
   *  page that draws them into its own state renders once, not twice. */
  onTurns?: (visible: VoiceTurn[]) => void;
  /** Read once, when the session opens. */
  history?: () => LiveHistoryMessage[];
  /** Read when the session opens; the API key by default. */
  source?: GptLiveSource;
  /** Read once, when the session opens: who does the work. */
  facts?: () => VoiceFacts;
}): {
  state: GptLiveState;
  error: string;
  turns: LiveTurns;
  /** Microphone and GPT-Live's voice, for level meters; null when idle. */
  streams: { mic: MediaStream | null; remote: MediaStream | null };
  start: () => Promise<void>;
  stop: () => void;
  /** The voice arrives but the device does not play it. */
  silent: boolean;
  /** Starts the playback again; to call from a click. */
  hear: () => void;
  /** `written`: the text is the agent's answer, already in the thread. */
  reply: (delegationId: string, text: string, written: boolean) => void;
  inform: (text: string) => void;
  expect: (delegationId: string, missionId: string, fallback: string) => void;
} {
  const [state, setState] = useState<GptLiveState>('idle');
  const [error, setError] = useState('');
  const [turns, setTurns] = useState<LiveTurns>(NO_TURNS);
  const [streams, setStreams] = useState<{ mic: MediaStream | null; remote: MediaStream | null }>({ mic: null, remote: null });
  const peer = useRef<RTCPeerConnection | null>(null);
  const channel = useRef<RTCDataChannel | null>(null);
  const mic = useRef<MediaStream | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const device = useRef<CallDevice | null>(null);
  const playbackTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [silent, setSilent] = useState(false);
  const transcript = useRef<VoiceTranscript>(emptyTranscript());
  const idleTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const finalized = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventSeq = useRef(0);
  const codex = useRef<{ callId: string; watch: AbortController } | null>(null);
  /** Source of the session in progress, whatever the setting becomes meanwhile. */
  const source = useRef<GptLiveSource>('api_key');
  const gate = useRef(createDelegationGate());
  const pendingDelegations = useRef(new Set<ReturnType<typeof setTimeout>>());
  const unknownTypes = useRef(new Set<string>());
  /** Audio time up to which the user's words are part of a request already announced whole. */
  const delegatedUntil = useRef<number | null>(null);
  /** Requests of the Codex delegations whose mission the daemon was not told yet. */
  const asked = useRef(new Map<string, string>());
  const stopRef = useRef<() => void>(() => {});
  const callbacks = useRef(opts);
  callbacks.current = opts;

  /** Turns last given to the screen, and the display frame that will give the
   *  words heard since. Only the screen waits: the transcript never does. */
  const onScreen = useRef<LiveTurns>(NO_TURNS);
  const frame = useRef<number | null>(null);

  const show = useCallback((next: LiveTurns) => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    const change = turnsChange(onScreen.current.visible, next.visible);
    if (change === 'none' && next.speaking === onScreen.current.speaking) return;
    onScreen.current = next;
    setTurns(next);
    if (change !== 'none') callbacks.current.onTurns?.(next.visible);
  }, []);

  /** Shows at once the words waiting for their frame. */
  const flushScreen = useCallback(() => {
    if (frame.current !== null) show(liveTurns(transcript.current));
  }, [show]);

  /** Applies a transition: new state, settled turns out, screen refreshed. A
   *  turn that starts or ends shows at once, after the last words of the
   *  previous state; more words in the same bubbles show with the next frame,
   *  however many fragments bring them. */
  const apply = useCallback((step: Step) => {
    const next = liveTurns(step.state);
    const change = turnsChange(onScreen.current.visible, next.visible);
    if (change === 'turns') flushScreen();
    transcript.current = step.state;
    if (step.journal.length > 0) callbacks.current.onJournal(step.journal);
    if (change === 'turns' || next.speaking !== onScreen.current.speaking) show(next);
    else if (change === 'words') frame.current ??= requestAnimationFrame(() => show(liveTurns(transcript.current)));
  }, [flushScreen, show]);

  const cleanup = useCallback(() => {
    flushScreen();
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    if (idleTimer.current) clearInterval(idleTimer.current);
    idleTimer.current = null;
    if (playbackTimer.current) clearInterval(playbackTimer.current);
    playbackTimer.current = null;
    device.current?.close();
    device.current = null;
    pendingDelegations.current.forEach(clearTimeout);
    pendingDelegations.current.clear();
    if (codex.current) {
      codex.current.watch.abort();
      endCodexCall(codex.current.callId);
      codex.current = null;
    }
    // Whatever was said and not yet settled still belongs to the conversation.
    const rest = flushAll(transcript.current);
    if (rest.journal.length > 0) callbacks.current.onJournal(rest.journal);
    mic.current?.getTracks().forEach((track) => track.stop());
    mic.current = null;
    channel.current?.close();
    channel.current = null;
    peer.current?.close();
    peer.current = null;
    transcript.current = emptyTranscript();
    onScreen.current = NO_TURNS;
    setTurns(NO_TURNS);
    setStreams({ mic: null, remote: null });
    setState('idle');
  }, [flushScreen]);

  const send = useCallback((event: Record<string, unknown>) => {
    const dc = channel.current;
    if (!dc || dc.readyState !== 'open') return;
    eventSeq.current += 1;
    dc.send(JSON.stringify({ event_id: `timon_${eventSeq.current}`, ...event }));
  }, []);

  const reply = useCallback((delegationId: string, text: string, written: boolean) => {
    if (source.current === 'codex') {
      asked.current.delete(delegationId);
      if (codex.current) void sayInCodexCall(codex.current.callId, text, 'answer', delegationId);
    } else {
      send({ type: 'session.commentary.append', delegation_id: delegationId, content: text });
    }
    if (written) apply(startRelay(transcript.current));
  }, [send, apply]);

  // A null delegation id is OpenAI's "general session context": GPT-Live
  // paraphrases commentary aloud whether or not it delegated anything.
  const inform = useCallback((text: string) => {
    if (source.current === 'codex') {
      if (codex.current) void sayInCodexCall(codex.current.callId, text, 'answer');
    } else {
      send({ type: 'session.commentary.append', delegation_id: null, content: text });
    }
    apply(startRelay(transcript.current));
  }, [send, apply]);

  const expect = useCallback((delegationId: string, missionId: string, fallback: string) => {
    const request = asked.current.get(delegationId);
    if (request === undefined || !codex.current) return;
    asked.current.delete(delegationId);
    void expectCodexAnswer(codex.current.callId, { delegationId, missionId, request, fallback });
  }, []);

  const delegate = useCallback((id: string, announced: string) => {
    const delegation = takeDelegation(transcript.current, announced);
    apply({ state: delegation.state, journal: [] });
    flushScreen();
    if (delegation.request) {
      if (source.current === 'codex') asked.current.set(id, delegation.request);
      const sent = callbacks.current.onDelegation({
        id, request: delegation.request, context: delegation.context, consumed: delegation.consumed, over: delegation.over,
      });
      const after = () => apply(journalAnchored(transcript.current));
      void Promise.resolve(sent).then(after, after);
    } else if (source.current === 'codex') {
      if (codex.current) void sayInCodexCall(codex.current.callId, NOTHING_HEARD, 'note');
    } else {
      // Nothing was heard: let GPT-Live ask again rather than post an empty turn.
      send({ type: 'session.thinking.append', delegation_id: id, content: NOTHING_HEARD });
    }
  }, [send, apply, flushScreen]);

  const onMessage = useCallback((raw: string) => {
    const event = readChannelEvent(raw);
    switch (event.kind) {
      case 'started':
        setState('live');
        return;
      case 'transcript':
        if (event.speaker === 'user') {
          // Transcribed after its delegation: no second bubble, and it does
          // not count as the user taking the floor again.
          // Words the request does not carry keep a bubble of their own.
          if (delegatedUntil.current !== null && event.startMs !== null && event.startMs < delegatedUntil.current
            && alreadyAsked(transcript.current, event.delta)) return;
          // A sniff is not the user taking the floor.
          if (!isNoiseOnly(event.delta)) gate.current.heard();
        } else {
          device.current?.voiceSpoke();
        }
        apply(appendFragment(
          transcript.current,
          event.speaker,
          { delta: event.delta, startMs: event.startMs, endMs: event.endMs },
          Date.now(),
          newTurnId,
        ));
        return;
      case 'delegation': {
        // Client mode is the only one this session opens, and OpenAI omits
        // `target` on some events: only an explicit other target is foreign.
        if (event.target !== null && event.target !== 'client') return;
        const announced = source.current === 'codex' ? event.request : '';
        // Set even for a delegation the daemon's word already served.
        if (announced && event.offsetMs !== null) delegatedUntil.current = event.offsetMs;
        if (gate.current.fromChannel(event.id, Date.now())) delegate(event.id, announced);
        return;
      }
      case 'closed':
        // A Codex call may have been closed for a reason only the daemon knows:
        // leave it the time to say it.
        if (source.current === 'codex') {
          closeTimer.current ??= setTimeout(cleanup, CODEX_REASON_MS);
          return;
        }
        finalized.current = true;
        cleanup();
        return;
      case 'error':
        console.warn(`[gpt-live] ${event.message}`);
        return;
      case 'unknown':
        if (!unknownTypes.current.has(event.type)) {
          unknownTypes.current.add(event.type);
          console.info(`[gpt-live] unknown event: ${event.type}`);
        }
        return;
      case 'ignored':
    }
  }, [apply, cleanup, delegate]);

  const watch = useCallback((callId: string) => {
    const controller = new AbortController();
    codex.current = { callId, watch: controller };
    // Locked while the call was opening.
    if (document.visibilityState === 'hidden') void setCodexHidden(callId, true);
    void watchCodexCall(callId, {
      delegation: (id, request) => {
        const timer = setTimeout(() => {
          pendingDelegations.current.delete(timer);
          if (gate.current.fromDaemon(id, Date.now())) delegate(id, request);
        }, DAEMON_DELEGATION_GRACE_MS);
        pendingDelegations.current.add(timer);
      },
      ended: (reason) => {
        // A call the daemon no longer knows ended while this page slept: the
        // route's own wording would not say that.
        const gone = (reason as { code?: unknown } | null)?.code === 'gpt_live_codex_call_not_found';
        setError(reason && !gone ? apiErrorMessage(reason) : t('gptLive.errorDropped'));
        finalized.current = true;
        cleanup();
      },
    }, controller.signal);
  }, [cleanup, delegate]);

  const start = useCallback(async () => {
    if (peer.current) return;
    setError('');
    setState('connecting');
    finalized.current = false;
    source.current = callbacks.current.source ?? 'api_key';
    gate.current = createDelegationGate();
    unknownTypes.current.clear();
    delegatedUntil.current = null;
    asked.current.clear();
    // Through Codex both may talk at once: the turns are cut differently.
    transcript.current = emptyTranscript(source.current === 'codex');
    try {
      const pc = new RTCPeerConnection();
      peer.current = pc;
      audio.current ??= newVoicePlayer();
      // Before the first `await`: we are still inside the click.
      const speaker = openCallDevice({
        element: audio.current,
        navigator: navigator as unknown as CallNavigator,
        source: source.current,
        onBlocked: setSilent,
        send: sendPlaybackReport,
        visible: () => document.visibilityState !== 'hidden',
        system: { title: t('gptLive.mediaTitle'), hangUp: () => stopRef.current() },
      });
      device.current = speaker;
      let incoming: MediaStreamTrack | null = null;
      pc.addEventListener('track', (event) => {
        incoming = event.track;
        const remote = new MediaStream([event.track]);
        speaker.attach(remote);
        setStreams((current) => ({ ...current, remote }));
      });
      playbackTimer.current = setInterval(() => {
        const stats = pc.getStats?.() ?? Promise.resolve(null);
        void stats.catch(() => null).then((report) => speaker.look(report, incoming?.muted ?? false));
      }, PLAYBACK_TICK_MS);
      try {
        // Without echo cancellation the voice, out of the speakers, would be
        // heard as the user.
        mic.current = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        throw new Error(t('gptLive.errorMic'));
      }
      for (const track of mic.current.getAudioTracks()) pc.addTrack(track, mic.current);
      const track = mic.current.getAudioTracks()[0];
      speaker.listening(track?.label ?? '', track);
      setStreams((current) => ({ ...current, mic: mic.current }));

      // The event channel must exist before the offer, or it is not negotiated.
      const dc = pc.createDataChannel('oai-events');
      channel.current = dc;
      dc.addEventListener('message', ({ data }) => { if (typeof data === 'string') onMessage(data); });
      dc.addEventListener('close', () => {
        if (channel.current !== dc || finalized.current) return;
        const drop = () => {
          setError(t('gptLive.errorDropped'));
          cleanup();
        };
        // Through Codex the daemon may know why: it gets the time to say so.
        if (source.current === 'codex') closeTimer.current ??= setTimeout(drop, CODEX_REASON_MS);
        else drop();
      });

      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc);
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error(t('gptLive.errorGeneric', { detail: 'no SDP offer' }));

      const language = `The user's interface language is ${getLocale()}.\n${missionFacts(callbacks.current.facts?.() ?? {})}`;
      const history = callbacks.current.history?.() ?? [];
      const throughCodex = source.current === 'codex';
      const offer = {
        sdp,
        instructions: throughCodex ? `${language}\n${CODEX_OPENING}` : language,
        history: throughCodex && history.at(-1)?.role === 'user' ? [...history, CODEX_HANDLED] : history,
      };
      let answer: string;
      if (source.current === 'codex') {
        const call = await startCodexCall(offer);
        // A stop() while the daemon was opening the call: it must not stay open.
        if (peer.current !== pc) {
          if (call.ok) endCodexCall(call.callId);
          return;
        }
        if (!call.ok) throw new Error(apiErrorMessage(call.body, { status: call.status }));
        watch(call.callId);
        answer = call.sdp;
      } else {
        const res = await fetch('/api/ui/gpt-live/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(offer),
        });
        const body = (await res.json().catch(() => ({}))) as { sdp?: unknown; code?: unknown };
        if (!res.ok || typeof body.sdp !== 'string') throw new Error(sessionError(body, res.status));
        answer = body.sdp;
      }
      // A stop() during the exchange already tore the peer down.
      if (peer.current !== pc) return;
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      idleTimer.current = setInterval(() => {
        const now = Date.now();
        const step = closeIdle(transcript.current, now);
        if (step.state !== transcript.current) { apply(step); return; }
        // GPT-Live's turn stays open through its pauses: the sphere must still
        // stop "speaking" when the audio does.
        if (isSpeaking(step.state, now) !== onScreen.current.speaking) show(liveTurns(step.state, now));
      }, IDLE_TICK_MS);
    } catch (e) {
      setError((e as Error).message);
      cleanup();
    }
  }, [apply, cleanup, onMessage, show, watch]);

  const stop = useCallback(() => {
    flushScreen();
    const dc = channel.current;
    // The daemon hangs a Codex call up: nothing to wait for on the channel.
    if (source.current === 'codex' || !dc || dc.readyState !== 'open') { cleanup(); return; }
    setState('closing');
    // Keep media and events alive until `session.closed`: it carries the
    // final usage and lets pending speech drain.
    send({ type: 'session.close' });
    closeTimer.current = setTimeout(cleanup, CLOSE_TIMEOUT_MS);
  }, [cleanup, flushScreen, send]);
  stopRef.current = stop;

  const hear = useCallback(() => device.current?.resume(), []);

  // A phone pauses a page it hides or locks: the daemon is told while the page
  // still runs, and on the way back it plays again, keeps the screen on again,
  // and says so if the call did not survive.
  useEffect(() => {
    const change = () => {
      if (!peer.current) return;
      const hidden = document.visibilityState === 'hidden';
      if (codex.current) void setCodexHidden(codex.current.callId, hidden);
      if (hidden) { device.current?.hide(); return; }
      device.current?.back();
      const connection = peer.current.connectionState;
      if (connection === 'failed' || connection === 'closed' || channel.current?.readyState === 'closed') {
        setError(t('gptLive.errorDropped'));
        finalized.current = true;
        cleanup();
      }
    };
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, [cleanup]);

  // Leaving the chat must not leave a billed session running behind it.
  useEffect(() => {
    // A closed tab runs no unmount: the daemon is told before the page goes.
    const leave = () => { if (codex.current) endCodexCall(codex.current.callId); };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      finalized.current = true;
      cleanup();
    };
  }, [cleanup]);

  return { state, error, turns, streams, start, stop, silent, hear, reply, inform, expect };
}
