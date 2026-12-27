/**
 * Hands-free conversation with a character: listen, send the turn when the
 * user stops talking, play the reply, listen again. The microphone isn't
 * recorded while the character thinks or speaks, so it can't hear itself.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { trpcClient } from '@/utils/trpc';
import { rms } from '@/lib/voice/pcm';
import { TurnDetector } from '@/lib/voice/turnDetector';
import { describeStartError } from './useLiveVoice';

export type TalkStatus = 'idle' | 'starting' | 'listening' | 'hearing' | 'thinking' | 'speaking';

export interface TalkLine {
  id: string;
  role: 'user' | 'character';
  text: string;
}

interface Session {
  ctx: AudioContext;
  stream: MediaStream;
  analyser: AnalyserNode;
  recorder: MediaRecorder | null;
  timer: number | null;
  playing: AudioBufferSourceNode | null;
}

const HISTORY_TURNS = 12;
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

function newRecorder(stream: MediaStream): MediaRecorder {
  const mimeType = MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  return new MediaRecorder(stream, {
    ...(mimeType ? { mimeType } : {}),
    audioBitsPerSecond: 48_000,
  });
}

function discard(recorder: MediaRecorder | null) {
  if (!recorder || recorder.state === 'inactive') return;
  recorder.ondataavailable = null;
  recorder.onstop = null;
  recorder.stop();
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(base64: string): ArrayBuffer {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer as ArrayBuffer;
}

export function useCharacterTalk(options: {
  universeId: string;
  entityId: string;
  voiceId?: string;
}) {
  const [status, setStatus] = useState<TalkStatus>('idle');
  const [lines, setLines] = useState<TalkLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);

  const sessionRef = useRef<Session | null>(null);
  /** Bumped on start/stop, so work from an ended conversation is dropped. */
  const runRef = useRef(0);
  const linesRef = useRef<TalkLine[]>([]);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const teardown = useCallback(() => {
    runRef.current += 1;
    const s = sessionRef.current;
    sessionRef.current = null;
    if (!s) return;
    if (s.timer !== null) window.clearInterval(s.timer);
    discard(s.recorder);
    if (s.playing) {
      s.playing.onended = null;
      s.playing.stop();
    }
    s.stream.getTracks().forEach((t) => t.stop());
    void s.ctx.close();
  }, []);

  const stop = useCallback(() => {
    teardown();
    setStatus('idle');
    setLevel(0);
  }, [teardown]);

  const addLine = (role: TalkLine['role'], text: string) => {
    linesRef.current = [...linesRef.current, { id: crypto.randomUUID(), role, text }];
    setLines(linesRef.current);
  };

  const listen = useCallback(
    (run: number) => {
      const s = sessionRef.current;
      if (!s || run !== runRef.current) return;

      const record = () => {
        discard(s.recorder);
        s.recorder = newRecorder(s.stream);
        s.recorder.start();
      };

      const send = async (recorder: MediaRecorder) => {
        try {
          const blob = await new Promise<Blob>((resolve) => {
            const chunks: Blob[] = [];
            recorder.ondataavailable = (e) => {
              if (e.data.size > 0) chunks.push(e.data);
            };
            recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
            recorder.stop();
          });
          const { universeId, entityId, voiceId } = optionsRef.current;
          const turn = await trpcClient.director.characterTurn.mutate({
            universeId,
            entityId,
            voiceId,
            audioBase64: await toBase64(blob),
            mimeType: blob.type || 'audio/webm',
            history: linesRef.current
              .slice(-HISTORY_TURNS)
              .map(({ role, text }) => ({ role, text })),
          });
          if (run !== runRef.current) return;
          if (!turn.transcript || !turn.reply) return listen(run);

          addLine('user', turn.transcript);
          addLine('character', turn.reply);
          if (!turn.audioBase64) return listen(run);

          const buffer = await s.ctx.decodeAudioData(fromBase64(turn.audioBase64));
          if (run !== runRef.current) return;
          const source = s.ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(s.ctx.destination);
          source.onended = () => {
            s.playing = null;
            listen(run);
          };
          s.playing = source;
          setStatus('speaking');
          source.start();
        } catch (err) {
          if (run !== runRef.current) return;
          stop();
          setError(err instanceof Error ? err.message : 'The conversation was interrupted.');
        }
      };

      record();
      setStatus('listening');
      const detector = new TurnDetector(performance.now());
      const samples = new Float32Array(s.analyser.fftSize);
      s.timer = window.setInterval(() => {
        s.analyser.getFloatTimeDomainData(samples);
        const loudness = rms(samples);
        setLevel(loudness);
        switch (detector.push(loudness, performance.now())) {
          case 'speech':
            setStatus('hearing');
            break;
          case 'trim':
            record();
            break;
          case 'idle':
            stop();
            setError('The conversation ended because it went quiet.');
            break;
          case 'end': {
            if (s.timer !== null) window.clearInterval(s.timer);
            s.timer = null;
            const recorder = s.recorder;
            s.recorder = null;
            setLevel(0);
            setStatus('thinking');
            if (recorder) void send(recorder);
            break;
          }
          default:
            break;
        }
      }, 50);
    },
    [stop]
  );

  const start = useCallback(async () => {
    teardown();
    const run = runRef.current;
    setError(null);
    linesRef.current = [];
    setLines([]);
    setStatus('starting');
    let stream: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('This browser can’t record from a microphone.');
      }
      // Created before the first await, inside the click, so replies may play.
      const ctx = new AudioContext();
      void ctx.resume();
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (err) {
        void ctx.close();
        throw err;
      }
      if (run !== runRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
        return;
      }
      const analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(analyser);
      sessionRef.current = { ctx, stream, analyser, recorder: null, timer: null, playing: null };
      listen(run);
    } catch (err) {
      if (run !== runRef.current) return;
      stop();
      setError(describeStartError(err));
    }
  }, [listen, stop, teardown]);

  /** Cut the character off and take the next turn. */
  const interrupt = useCallback(() => {
    // `onended` fires on stop() and goes back to listening.
    sessionRef.current?.playing?.stop();
  }, []);

  useEffect(() => teardown, [teardown]);

  return { status, lines, error, level, start, stop, interrupt };
}
