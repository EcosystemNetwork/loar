/** Pick a character, a moment in the story and a voice, then talk. */
import { useState } from 'react';
import { cn } from '@/lib/utils';
import type { trpcClient } from '@/utils/trpc';
import { Conversation, field, SpeechSelect } from './Conversation';
import { StoryPointSelect } from './StoryPointSelect';
import { canUseDeviceVoice, type SpeechMode } from './useSpeech';

export type Cast = Awaited<ReturnType<typeof trpcClient.showrunner.cast.query>>;

export function CharacterChat({
  universeId,
  cast,
  initialCharacterId,
}: {
  universeId: string;
  cast: Cast;
  initialCharacterId?: string;
}) {
  const [characterId, setCharacterId] = useState(
    cast.characters.some((c) => c.id === initialCharacterId)
      ? initialCharacterId!
      : cast.characters[0]?.id
  );
  const [at, setAt] = useState(cast.storyPoints.at(-1)!.id);
  const [mode, setMode] = useState<SpeechMode>(canUseDeviceVoice() ? 'device' : 'off');
  const character = cast.characters.find((c) => c.id === characterId);
  const effectiveMode = mode === 'character' && !character?.voice ? 'device' : mode;

  if (!character) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        This universe has no characters with a written wiki entry yet.
      </p>
    );
  }

  return (
    <div className="grid gap-6 md:grid-cols-[16rem_1fr]">
      <div className="space-y-4">
        {character.imageUrl && (
          <img
            src={character.imageUrl}
            alt=""
            className="hidden aspect-square w-full rounded-lg object-cover md:block"
          />
        )}
        <label className="block text-xs text-muted-foreground">
          Character
          <select
            value={characterId}
            onChange={(e) => setCharacterId(e.target.value)}
            className={cn(field, 'mt-1 block h-10 w-full')}
          >
            {cast.characters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <StoryPointSelect
          label="When in the story"
          points={cast.storyPoints}
          value={at}
          onChange={setAt}
        />
        <SpeechSelect character={character} mode={effectiveMode} onChange={setMode} />
      </div>

      <Conversation
        // Someone else, or another moment, doesn't remember this conversation.
        key={`${character.id} ${at}`}
        universeId={universeId}
        character={character}
        at={at}
        mode={effectiveMode}
      />
    </div>
  );
}
