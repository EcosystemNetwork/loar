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

/** Some browsers, such as Brave on Linux, can speak but have no voices, and stay silent. */
async function hasDeviceVoice(): Promise<boolean> {
  if (!canUseDeviceVoice()) return false;
  const synth = window.speechSynthesis;
  if (synth.getVoices().length > 0) return true;
  // The list can load a moment after the page.
  await new Promise<void>((resolve) => {
    synth.addEventListener('voiceschanged', () => resolve(), { once: true });
    setTimeout(resolve, 1_000);
  });
  return synth.getVoices().length > 0;
}

const NO_VOICE = 'This browser has no voice of its own.';

export function useSpeech() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  /** Raised by every new line and every stop, so a late reply isn't played. */
  const turn = useRef(0);
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    turn.current++;
    audio.current?.pause();
    audio.current = null;
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    if (canUseDeviceVoice()) window.speechSynthesis.cancel();
  }, []);
  useEffect(() => stop, [stop]);

  const speak = useCallback(
    async (text: string, mode: SpeechMode, voice: CharacterVoice | null) => {
      stop();
      setError(null);
      if (mode === 'off') return;
      const mine = turn.current;
      let problem: string | null = null;
      if (mode === 'character' && voice) {
        try {
          const spoken = await trpcClient.tts.synthesize.mutate({
            ...voice,
            text,
            format: 'mp3',
            persist: false,
          });
          if (mine !== turn.current) return;
          const bytes = Uint8Array.from(atob(spoken.audioBase64 ?? ''), (c) => c.charCodeAt(0));
          // A blob, because the site's content security policy blocks data: audio.
          url.current = URL.createObjectURL(new Blob([bytes], { type: spoken.contentType }));
          audio.current = new Audio(url.current);
          await audio.current.play();
          return;
        } catch (err) {
          if (mine !== turn.current) return;
          problem = (err as Error).message;
        }
      }
      const canSpeak = await hasDeviceVoice();
      if (mine !== turn.current) return;
      if (canSpeak) {
        if (problem) setError(`Using your device's voice instead: ${problem}`);
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
      } else {
        setError(
          problem ??
            (voice
              ? `${NO_VOICE} Choose the character's voice instead.`
              : `${NO_VOICE} The universe's team can give this character one under NPC settings.`)
        );
      }
    },
    [stop]
  );

  return { speak, stop, error };
}
