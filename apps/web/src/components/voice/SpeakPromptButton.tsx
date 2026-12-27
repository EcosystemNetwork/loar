import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square } from 'lucide-react';
import { toast } from 'sonner';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { trpcClient } from '@/utils/trpc';

const TOOL_PILL =
  'inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-muted/30 px-3 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-50';

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result ?? '');
      resolve(result.includes(',') ? result.split(',').pop()! : result);
    };
    reader.onerror = () => reject(new Error('Could not read microphone audio'));
    reader.readAsDataURL(blob);
  });
}

/** Dictation button. Renders nothing while the admin dictation switch is off. */
export function SpeakPromptButton({
  onTranscript,
  disabled,
  idleLabel = 'Speak prompt',
}: {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  idleLabel?: string;
}) {
  const { voiceDictationEnabled } = useFeatureFlags();
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };
  // Leaving the page mid-recording must release the microphone.
  useEffect(() => stopTracks, []);

  const finish = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    setBusy(true);
    try {
      const blob = await new Promise<Blob>((resolve) => {
        recorder.onstop = () => {
          resolve(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
        };
        if (recorder.state !== 'inactive') recorder.stop();
        else resolve(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
      });
      stopTracks();
      recorderRef.current = null;
      setRecording(false);
      if (blob.size === 0) {
        toast.error('No audio captured');
        return;
      }
      const audioBase64 = await blobToBase64(blob);
      const result: any = await trpcClient.voice.transcribe.mutate({
        audioBase64,
        mimeType: blob.type || 'audio/webm',
        purpose: 'prompt',
      });
      const text = String(result?.text ?? '').trim();
      if (!text) {
        toast.error('Could not transcribe that clip');
        return;
      }
      onTranscript(text);
    } catch (err: any) {
      toast.error(err?.message || 'Voice-to-prompt failed');
    } finally {
      setBusy(false);
    }
  }, [onTranscript]);

  const start = useCallback(async () => {
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setUnavailable('Microphone is not available in this browser');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setUnavailable('Recording is not supported in this browser');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err: any) {
      stopTracks();
      const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      setUnavailable(denied ? 'Microphone permission denied' : 'Could not start microphone');
      toast.error(denied ? 'Microphone permission denied' : 'Could not start microphone');
    }
  }, []);

  const label = unavailable
    ? unavailable
    : recording
      ? 'Stop recording'
      : busy
        ? 'Transcribing…'
        : idleLabel;

  if (!voiceDictationEnabled) return null;

  return (
    <button
      type="button"
      className={TOOL_PILL}
      disabled={disabled || busy || !!unavailable}
      title={label}
      onClick={() => {
        if (recording) void finish();
        else void start();
      }}
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : recording ? (
        <Square className="h-3.5 w-3.5 text-destructive" />
      ) : (
        <Mic className="h-3.5 w-3.5" />
      )}
      {recording ? 'Stop' : idleLabel}
    </button>
  );
}
