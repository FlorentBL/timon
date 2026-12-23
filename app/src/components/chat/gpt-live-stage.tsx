'use client';

import { useEffect, useState } from 'react';
import { VoiceSphereInline } from '@/components/cockpit/voice-sphere-inline';
import { levelOf, QUIET, sphereLook, stepActivity } from '@/lib/gpt-live/activity';
import { SPHERE_FFT_SIZE } from '@/lib/voice-sphere-motion';
import type { LiveTurns } from '@/lib/gpt-live/use-gpt-live';
import { cn } from '@/lib/utils';

type Streams = { mic: MediaStream | null; remote: MediaStream | null };

type Nodes = { mic: AnalyserNode | null; remote: AnalyserNode | null };

const NO_NODES: Nodes = { mic: null, remote: null };

const ACTIVITY_TICK_MS = 50;

/** The analysers of both streams, on a single AudioContext closed with the
 *  session: an open context keeps the audio device busy after the call. None
 *  is given out while the context is suspended (a phone does it to a page in
 *  the background): it would measure a silence that is not there. */
function useAnalysers(streams: Streams): Nodes {
  const [nodes, setNodes] = useState<Nodes>(NO_NODES);
  useEffect(() => {
    if (!streams.mic && !streams.remote) return;
    if (typeof window === 'undefined' || !window.AudioContext) return;
    const ctx = new AudioContext();
    const resume = () => {
      if (!document.hidden && ctx.state !== 'running') {
        void ctx.resume().catch(() => { /* the sphere then keeps its own rhythm */ });
      }
    };
    const tap = (stream: MediaStream | null): AnalyserNode | null => {
      if (!stream || stream.getAudioTracks().length === 0) return null;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = SPHERE_FFT_SIZE;
      // The sphere smooths by elapsed time; this one would add a delay that
      // depends on how often the analyser is read.
      analyser.smoothingTimeConstant = 0;
      // Measured only, never routed to the speakers: the <audio> element
      // already plays GPT-Live, a second path would echo.
      ctx.createMediaStreamSource(stream).connect(analyser);
      return analyser;
    };
    const taps: Nodes = { mic: tap(streams.mic), remote: tap(streams.remote) };
    const publish = () => setNodes(ctx.state === 'running' ? taps : NO_NODES);
    ctx.addEventListener('statechange', publish);
    document.addEventListener('visibilitychange', resume);
    publish();
    resume();
    return () => {
      ctx.removeEventListener('statechange', publish);
      document.removeEventListener('visibilitychange', resume);
      setNodes(NO_NODES);
      void ctx.close().catch(() => { /* already closed */ });
    };
  }, [streams.mic, streams.remote]);
  return nodes;
}

/** Whether the user, and the voice, can be heard right now. */
function useActivity(mic: AnalyserNode | null, remote: AnalyserNode | null): { userTalking: boolean; voiceAudible: boolean } {
  const [heard, setHeard] = useState({ userTalking: false, voiceAudible: false });
  useEffect(() => {
    if (!mic && !remote) return;
    const samples = new Uint8Array(SPHERE_FFT_SIZE);
    const level = (node: AnalyserNode | null): number => {
      if (!node) return 0;
      node.getByteTimeDomainData(samples);
      return levelOf(samples);
    };
    let activity = QUIET;
    const timer = setInterval(() => {
      activity = stepActivity(activity, { mic: level(mic), remote: level(remote) }, Date.now());
      const userTalking = activity.user.open;
      const voiceAudible = activity.voice.open;
      setHeard((current) => (current.userTalking === userTalking && current.voiceAudible === voiceAudible
        ? current
        : { userTalking, voiceAudible }));
    }, ACTIVITY_TICK_MS);
    return () => {
      clearInterval(timer);
      setHeard({ userTalking: false, voiceAudible: false });
    };
  }, [mic, remote]);
  return heard;
}

/**
 * Live mode of the chat while a GPT-Live session runs: the voice sphere alone,
 * laid over the composer. Its anchor has no height, so the thread and the bars
 * above the input do not move when the session starts or stops; the
 * composer's GPT-Live button carries the state and ends the session.
 */
export function GptLiveStage({ turns, streams, waiting, compact }: {
  turns: LiveTurns;
  streams: Streams;
  /** A delegated request is still with the agent. */
  waiting: boolean;
  compact?: boolean;
}) {
  const analysers = useAnalysers(streams);
  const activity = useActivity(analysers.mic, analysers.remote);
  const look = sphereLook({
    userTalking: activity.userTalking,
    // Without a meter on the voice, its transcript is all there is to go by.
    voiceAudible: analysers.remote ? activity.voiceAudible : turns.speaking,
    waiting,
  });

  return (
    // `z-20` lifts the sphere ABOVE the composer (`z-10`): laid behind its
    // card it read as a shapeless halo. It takes no pointer event, so
    // the input and its buttons stay clickable through it.
    <div
      data-voice-stage=""
      className={cn(
        'pointer-events-none relative z-20 mx-auto h-0 w-full',
        compact ? 'max-w-full' : 'max-w-3xl',
      )}
    >
      {/* This anchor sits on the composer's top edge: a quarter of the sphere
          rises above it, the rest covers the composer. */}
      <VoiceSphereInline
        state={look.state}
        analyser={look.hear === 'remote' ? analysers.remote : analysers.mic}
        className={cn(
          'absolute left-1/2 top-0 -translate-x-1/2 -translate-y-1/4',
          compact ? 'size-40' : 'size-56',
        )}
      />
    </div>
  );
}
