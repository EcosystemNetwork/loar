/** When each word is spoken, so a character's mouth can follow the sound. */
export interface WordTiming {
  word: string;
  /** Seconds from the start of the audio. */
  start: number;
  end: number;
}

/** ElevenLabs times every character. Join them into words. */
export function wordsFromCharacters(
  alignment:
    | {
        characters?: string[];
        character_start_times_seconds?: number[];
        character_end_times_seconds?: number[];
      }
    | null
    | undefined
): WordTiming[] | null {
  const chars = alignment?.characters ?? [];
  const starts = alignment?.character_start_times_seconds ?? [];
  const ends = alignment?.character_end_times_seconds ?? [];
  if (chars.length === 0 || starts.length !== chars.length || ends.length !== chars.length) {
    return null;
  }
  const words: WordTiming[] = [];
  let open: WordTiming | null = null;
  chars.forEach((char, i) => {
    if (!char.trim()) {
      open = null;
    } else if (open) {
      open.word += char;
      open.end = ends[i];
    } else {
      open = { word: char, start: starts[i], end: ends[i] };
      words.push(open);
    }
  });
  return words.length > 0 ? words : null;
}
