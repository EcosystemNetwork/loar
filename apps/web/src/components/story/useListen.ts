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

export function useListen(onHeard: (text: string) => void, listenWith: ListenWith) {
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

  const cancel = useCallback(() => {
    run.current++;
    release.current();
    release.current = () => {};
    setStatus('idle');
  }, []);
  useEffect(() => cancel, [cancel]);

  const record = useCallback(
    async (mine: number) => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (mine !== run.current) return stream.getTracks().forEach((t) => t.stop());
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const mimeType = MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));

      let chunks: Blob[] = [];
      let recorder: MediaRecorder;
      const begin = () => {
        const mineChunks: Blob[] = (chunks = []);
        recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48_000 });
        recorder.ondataavailable = (e) => mineChunks.push(e.data);
        recorder.start();
      };
      begin();

      const free = () => {
        clearInterval(timer);
        if (recorder.state !== 'inactive') recorder.stop();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
      };
      const finish = async () => {
        finishNow.current = () => {};
        clearInterval(timer);
        try {
          await new Promise<void>((resolve) => {
            recorder.onstop = () => resolve();
            recorder.stop();
          });
          free();
          if (mine !== run.current) return;
          release.current = () => {};
          setStatus('writing');
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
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

      const detector = new TurnDetector(performance.now());
      const samples = new Float32Array(analyser.fftSize);
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const event = detector.push(rms(samples), performance.now());
        if (event === 'end') void finish();
        if (event === 'trim') {
          recorder.stop();
          begin();
        }
        if (event === 'idle') {
          cancel();
          setError("Didn't hear anything. Check your microphone and try again.");
        }
      }, 50);
      finishNow.current = () => void finish();
      release.current = free;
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

    const Recognition = provider.current === 'auto' ? browserRecognition() : null;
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
