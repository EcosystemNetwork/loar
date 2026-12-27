/**
 * Hears one thing the user says and turns it into text. With `auto` it uses the
 * browser's own speech recognition where that works (free). Otherwise, as in
 * Brave and Firefox, it records until they stop talking and has the server
 * write it down with a speech provider, which their key or credits pay for.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { describeStartError } from '@/hooks/useLiveVoice';
import { rms } from '@/lib/voice/pcm';
import { TurnDetector } from '@/lib/voice/turnDetector';
import { trpcClient } from '@/utils/trpc';

/** `auto`, or a model id from `voice.listenOptions`. */
export type ListenWith = string;
export type ListenStatus = 'idle' | 'listening' | 'writing';

interface Recognition {
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: (e: { error: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}

/** Quietest speech level: low, for microphones with little gain. */
const FAINT = 0.005;
const NOTHING_HEARD_MS = 6_000;
const MAX_UNMEASURED_MS = 45_000;

const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** Set once the browser's recognition turns out not to work, so it isn't tried again. */
let recognitionBroken = false;

function browserRecognition(): (new () => Recognition) | null {
  // Brave has the API but blocks the service behind it.
  if (recognitionBroken || 'brave' in navigator) return null;
  const w = window as unknown as Record<string, new () => Recognition>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const canListen = () =>
  typeof window !== 'undefined' &&
  (!!browserRecognition() ||
    (typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia));

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',').pop()!);
    reader.onerror = () => reject(new Error('The recording could not be read.'));
    reader.readAsDataURL(blob);
  });

/** The microphones plugged in. Browsers hide them until one was allowed, so `refresh` changes then. */
export function useMicrophones(refresh: unknown): Array<{ id: string; name: string }> {
  const [found, setFound] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!devices?.enumerateDevices) return;
    let current = true;
    const look = () =>
      devices.enumerateDevices().then(
        (all) => {
          if (!current) return;
          const mics = all.filter(
            (d) =>
              d.kind === 'audioinput' &&
              d.label &&
              !['', 'default', 'communications'].includes(d.deviceId)
          );
          setFound(mics.map((d) => ({ id: d.deviceId, name: d.label })));
        },
        () => {}
      );
    void look();
    devices.addEventListener?.('devicechange', look);
    return () => {
      current = false;
      devices.removeEventListener?.('devicechange', look);
    };
  }, [refresh]);
  return found;
}

/** `microphoneId` is from `useMicrophones`; empty is the system's default. */
export function useListen(
  onHeard: (text: string) => void,
  listenWith: ListenWith,
  microphoneId = ''
) {
  const [status, setStatus] = useState<ListenStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  /** Raised by every start and cancel, so work from an earlier one is dropped. */
  const run = useRef(0);
  const finishNow = useRef<() => void>(() => {});
  const release = useRef<() => void>(() => {});
  const heard = useRef(onHeard);
  heard.current = onHeard;
  const provider = useRef(listenWith);
  provider.current = listenWith;
  const microphone = useRef(microphoneId);
  microphone.current = microphoneId;

  const cancel = useCallback(() => {
    run.current++;
    release.current();
    release.current = () => {};
    setStatus('idle');
  }, []);
  useEffect(() => cancel, [cancel]);

  const record = useCallback(
    async (mine: number) => {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          // `ideal`: if it was unplugged, the system's default is used instead.
          deviceId: microphone.current ? { ideal: microphone.current } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (mine !== run.current) return stream.getTracks().forEach((t) => t.stop());
      let timer: ReturnType<typeof setInterval> | undefined;
      let ctx: AudioContext | undefined;
      let recorder: MediaRecorder | undefined;
      const free = () => {
        clearInterval(timer);
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        stream.getTracks().forEach((t) => t.stop());
        void ctx?.close();
      };
      release.current = free;

      const chunks: Blob[] = [];
      const mimeType = MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
      const recording = (recorder = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: 48_000,
      }));
      recording.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise<void>((resolve) => (recording.onstop = () => resolve()));
      recording.start();

      let finishing = false;
      const finish = async () => {
        if (finishing || mine !== run.current) return;
        finishing = true;
        finishNow.current = () => {};
        try {
          free();
          await stopped;
          if (mine !== run.current) return;
          release.current = () => {};
          setError(null);
          setStatus('writing');
          const blob = new Blob(chunks, { type: recording.mimeType || 'audio/webm' });
          const { text } = await trpcClient.voice.hear.mutate({
            audioBase64: await toBase64(blob),
            mimeType: blob.type.split(';')[0],
            modelId: provider.current === 'auto' ? undefined : provider.current,
          });
          if (mine !== run.current) return;
          setStatus('idle');
          if (text.trim()) heard.current(text.trim());
          else setError("Didn't catch that. Try again.");
        } catch (err) {
          if (mine !== run.current) return;
          setStatus('idle');
          setError((err as Error).message);
        }
      };
      // Unplugged, or a headset that switched off: use what was said so far.
      stream.getAudioTracks().forEach((t) => (t.onended = () => void finish()));
      finishNow.current = () => void finish();

      const startedAt = performance.now();
      try {
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        // It can start paused, and would then measure silence.
        void ctx.resume();
        const detector = new TurnDetector(startedAt, FAINT);
        const samples = new Float32Array(analyser.fftSize);
        let spoke = false;
        let warned = false;
        timer = setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          const now = performance.now();
          const event = detector.push(rms(samples), now);
          if (event === 'speech') {
            spoke = true;
            if (warned) setError(null);
          }
          if (event === 'end') void finish();
          if (event === 'idle') {
            cancel();
            setError("Didn't hear anything. Try another microphone.");
          } else if (!spoke && !warned && now - startedAt > NOTHING_HEARD_MS) {
            warned = true;
            setError(
              'No sound from this microphone yet. If you are talking, choose another one below.'
            );
          }
        }, 50);
      } catch {
        // Some browsers can't measure some microphones (Firefox, when the sample
        // rates differ). Recording still works: they press stop when done.
        timer = setInterval(() => {
          if (performance.now() - startedAt > MAX_UNMEASURED_MS) void finish();
        }, 500);
      }
    },
    [cancel]
  );

  const start = useCallback(async () => {
    cancel();
    setError(null);
    const mine = run.current;
    setStatus('listening');
    const fallBack = () =>
      record(mine).catch((err) => {
        if (mine !== run.current) return;
        cancel();
        setError(describeStartError(err));
      });

    // The browser's recognition only ever hears the default microphone.
    const Recognition =
      provider.current === 'auto' && !microphone.current ? browserRecognition() : null;
    if (!Recognition) return fallBack();
    const recognition = new Recognition();
    let text = '';
    let failed: string | null = null;
    recognition.onresult = (e) => (text = e.results[0][0].transcript.trim());
    recognition.onerror = (e) => (failed = e.error);
    recognition.onend = () => {
      if (mine !== run.current) return;
      if (failed === 'network' || failed === 'service-not-allowed') {
        recognitionBroken = true;
        void fallBack();
        return;
      }
      release.current = () => {};
      setStatus('idle');
      if (text) heard.current(text);
      else if (failed === 'not-allowed') setError('Microphone access was denied.');
      else setError("Didn't catch that. Try again.");
    };
    finishNow.current = () => recognition.stop();
    release.current = () => recognition.abort();
    recognition.start();
  }, [cancel, record]);

  /** Stop listening and use what was said so far. */
  const finish = useCallback(() => finishNow.current(), []);

  return { status, error, start, finish, cancel };
}
