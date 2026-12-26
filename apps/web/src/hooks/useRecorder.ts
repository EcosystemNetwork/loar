/** Press-to-record microphone capture. */
import { useCallback, useEffect, useRef, useState } from 'react';

const TYPES = ['audio/webm', 'audio/mp4'];

export function useRecorder() {
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const release = () => {
    recorderRef.current?.stream.getTracks().forEach((t) => t.stop());
    recorderRef.current = null;
  };
  useEffect(() => release, []);

  /** Throws when the browser can't record or the user says no. */
  const start = useCallback(async () => {
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser can't record audio");
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
      throw new Error('LOAR needs microphone access to hear you');
    });
    const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    chunksRef.current = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorderRef.current = recorder;
    recorder.start();
    setRecording(true);
  }, []);

  const stop = useCallback(async (): Promise<Blob | null> => {
    const recorder = recorderRef.current;
    if (!recorder) return null;
    await new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
      if (recorder.state === 'inactive') resolve();
      else recorder.stop();
    });
    release();
    setRecording(false);
    const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
    return blob.size > 0 ? blob : null;
  }, []);

  return { recording, start, stop };
}
