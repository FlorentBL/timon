'use client';

import { useEffect, useState } from 'react';
import { VoiceSphereInline } from '@/components/cockpit/voice-sphere-inline';
import { levelOf, QUIET, sphereLook, stepActivity } from '@/lib/gpt-live/activity';
import type { LiveTurns } from '@/lib/gpt-live/use-gpt-live';
import { cn } from '@/lib/utils';

type Streams = { mic: MediaStream | null; remote: MediaStream | null };

type Nodes = {
  mic: AnalyserNode | null;
  remote: AnalyserNode | null;
  /** Longer windows of the same streams, to measure who is making sound. */
  micMeter: AnalyserNode | null;
  remoteMeter: AnalyserNode | null;
};

const NO_NODES: Nodes = { mic: null, remote: null, micMeter: null, remoteMeter: null };

const ACTIVITY_TICK_MS = 50;

/** The analysers of both streams, on a single AudioContext closed with the
 *  session: an open context keeps the audio device busy after the call. */
function useAnalysers(streams: Streams): Nodes {
  const [nodes, setNodes] = useState<Nodes>(NO_NODES);
  useEffect(() => {
    if (!streams.mic && !streams.remote) return;
    if (typeof window === 'undefined' || !window.AudioContext) return;
    const ctx = new AudioContext();
    void ctx.resume().catch(() => { /* a suspended context only flattens the sphere */ });
    const tap = (stream: MediaStream | null, fftSize: number): AnalyserNode | null => {
      if (!stream || stream.getAudioTracks().length === 0) return null;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = fftSize;
      analyser.smoothingTimeConstant = 0.8;
      // Measured only, never routed to the speakers: the <audio> element
      // already plays GPT-Live, a second path would echo.
      ctx.createMediaStreamSource(stream).connect(analyser);
      return analyser;
    };
    setNodes({
      mic: tap(streams.mic, 128),
      remote: tap(streams.remote, 128),
      micMeter: tap(streams.mic, 2048),
      remoteMeter: tap(streams.remote, 2048),
    });
    return () => {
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
    const samples = new Uint8Array(2048);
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
  const activity = useActivity(analysers.micMeter, analysers.remoteMeter);
  const look = sphereLook({
    userTalking: activity.userTalking,
    // Without a meter on the voice, its transcript is all there is to go by.
    voiceAudible: analysers.remoteMeter ? activity.voiceAudible : turns.speaking,
    waiting,
  });

  return (
    // `z-20` lifts the sphere ABOVE the composer (`z-10`): laid behind a
    // blurred card it read as a shapeless halo. It takes no pointer event, so
    // the input and its buttons stay clickable through it.
    <div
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
