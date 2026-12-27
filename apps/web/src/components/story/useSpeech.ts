/**
 * Reads a character's lines aloud: free with the device's own voice, or with
 * the voice the creators picked, which the listener's key or credits pay for.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { trpcClient } from '@/utils/trpc';

export type SpeechMode = 'off' | 'device' | 'character';
export interface CharacterVoice {
  modelId: string;
  voiceId: string;
}

export const canUseDeviceVoice = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

export function useSpeech() {
  const audio = useRef<HTMLAudioElement | null>(null);
  /** Raised by every new line and every stop, so a late reply isn't played. */
  const turn = useRef(0);
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    turn.current++;
    audio.current?.pause();
    audio.current = null;
    if (canUseDeviceVoice()) window.speechSynthesis.cancel();
  }, []);
  useEffect(() => stop, [stop]);

  const speak = useCallback(
    async (text: string, mode: SpeechMode, voice: CharacterVoice | null) => {
      stop();
      setError(null);
      if (mode === 'off') return;
      const mine = turn.current;
      if (mode === 'character' && voice) {
        try {
          const spoken = await trpcClient.tts.synthesize.mutate({
            ...voice,
            text,
            format: 'mp3',
            persist: false,
          });
          if (mine !== turn.current) return;
          audio.current = new Audio(`data:${spoken.contentType};base64,${spoken.audioBase64}`);
          await audio.current.play();
          return;
        } catch (err) {
          if (mine !== turn.current) return;
          setError(`Using your device's voice instead: ${(err as Error).message}`);
        }
      }
      if (canUseDeviceVoice()) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
      }
    },
    [stop]
  );

  return { speak, stop, error };
}
