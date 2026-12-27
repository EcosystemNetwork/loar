/**
 * Talk to a character as they are at one point in the story. The server only
 * gives the character what they would know by then. The conversation lives in
 * this page and is gone when it closes.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Loader2, Send, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { trpcClient } from '@/utils/trpc';
import { StoryPointSelect } from './StoryPointSelect';
import { canUseDeviceVoice, useSpeech, type SpeechMode } from './useSpeech';

export type Cast = Awaited<ReturnType<typeof trpcClient.showrunner.cast.query>>;
type Character = Cast['characters'][number];
interface Line {
  who: 'visitor' | 'character';
  text: string;
}

/** The server takes at most 30. */
const HISTORY = 20;
const field =
  'rounded-md border border-border bg-muted px-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500/60';

/** Stock voices only, for the universe's team. */
function VoicePicker({ universeId, character }: { universeId: string; character: Character }) {
  const queryClient = useQueryClient();
  const { data: models = [] } = useQuery({
    queryKey: ['tts-models'],
    queryFn: () => trpcClient.tts.listModels.query(),
  });
  const save = useMutation({
    mutationFn: (value: string) => {
      const [modelId, voiceId] = value ? (JSON.parse(value) as [string, string]) : [];
      return trpcClient.showrunner.setVoice.mutate({
        universeId,
        characterId: character.id,
        voice: modelId && voiceId ? { modelId, voiceId } : null,
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['showrunner-cast', universeId] }),
  });
  const { voice } = character;
  return (
    <label className="block text-xs text-muted-foreground">
      {character.name}'s voice (only your team sees this)
      <select
        className={cn(field, 'mt-1 block h-10 w-full')}
        value={voice ? JSON.stringify([voice.modelId, voice.voiceId]) : ''}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value)}
      >
        <option value="">None</option>
        {models
          .filter((m) => m.voices.length > 0)
          .map((m) => (
            <optgroup key={m.id} label={m.displayName}>
              {m.voices.map((v) => (
                <option key={v.id} value={JSON.stringify([m.id, v.id])}>
                  {v.name}
                </option>
              ))}
            </optgroup>
          ))}
      </select>
      {save.error && <span className="text-destructive">{save.error.message}</span>}
    </label>
  );
}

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
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<SpeechMode>(canUseDeviceVoice() ? 'device' : 'off');
  const { speak, stop, error: speechError } = useSpeech();
  const end = useRef<HTMLDivElement>(null);
  const character = cast.characters.find((c) => c.id === characterId);
  const effectiveMode = mode === 'character' && !character?.voice ? 'device' : mode;

  const talk = useMutation({
    mutationFn: (message: string) =>
      trpcClient.showrunner.talk.mutate({
        universeId,
        characterId: characterId!,
        at,
        message,
        history: lines.slice(-HISTORY),
      }),
    onSuccess: ({ reply }, message) => {
      setLines((l) => [...l, { who: 'visitor', text: message }, { who: 'character', text: reply }]);
      void speak(reply, effectiveMode, character?.voice ?? null);
    },
    // Give the words back so they can be sent again.
    onError: (_err, message) => setDraft((d) => d || message),
  });

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'nearest' });
  }, [lines, talk.isPending]);

  if (!character) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        This universe has no characters with a written wiki entry yet.
      </p>
    );
  }

  function restart() {
    stop();
    setLines([]);
    talk.reset();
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
            disabled={talk.isPending}
            onChange={(e) => {
              setCharacterId(e.target.value);
              restart();
            }}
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
          disabled={talk.isPending}
          onChange={(id) => {
            setAt(id);
            restart();
          }}
        />
        <label className="block text-xs text-muted-foreground">
          Voice
          <select
            value={effectiveMode}
            onChange={(e) => {
              stop();
              setMode(e.target.value as SpeechMode);
            }}
            className={cn(field, 'mt-1 block h-10 w-full')}
          >
            <option value="off">Off</option>
            {canUseDeviceVoice() && <option value="device">Your device's voice (free)</option>}
            {character.voice && (
              <option value="character">{character.name}'s voice (your key or credits)</option>
            )}
          </select>
        </label>
        {cast.canSetVoices && <VoicePicker universeId={universeId} character={character} />}
      </div>

      <div className="flex min-h-[24rem] flex-col rounded-lg border border-violet-500/30 bg-violet-500/5">
        <div
          role="log"
          aria-label={`Conversation with ${character.name}`}
          className="max-h-[60vh] flex-1 space-y-3 overflow-y-auto p-4"
        >
          {lines.length === 0 && !talk.isPending && (
            <p className="text-sm text-muted-foreground">
              {character.name} knows only what has happened by this point in the story. Changing the
              character or the moment starts a new conversation.
            </p>
          )}
          {[...lines, ...(talk.isPending ? [{ who: 'visitor', text: talk.variables }] : [])].map(
            (line, i) => (
              <div
                key={i}
                className={cn(
                  'flex max-w-[85%] items-start gap-1 rounded-lg px-3 py-2 text-sm',
                  line.who === 'visitor'
                    ? 'ml-auto w-fit bg-violet-600 text-white'
                    : 'w-fit bg-muted text-foreground'
                )}
              >
                <p className="whitespace-pre-wrap break-words">
                  <span className="sr-only">
                    {line.who === 'visitor' ? 'You' : character.name}:{' '}
                  </span>
                  {line.text}
                </p>
                {line.who === 'character' && effectiveMode !== 'off' && (
                  <button
                    type="button"
                    aria-label="Play again"
                    onClick={() => void speak(line.text, effectiveMode, character.voice)}
                    className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )
          )}
          {talk.isPending && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {lines.length === 0
                ? `Working out what ${character.name} knows by now. This can take a minute…`
                : `${character.name} is thinking…`}
            </p>
          )}
          <div ref={end} />
        </div>
        {(talk.error || speechError) && (
          <p role="alert" className="flex items-start gap-2 px-4 pb-2 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {talk.error?.message ?? speechError}
          </p>
        )}
        <form
          className="flex gap-2 border-t border-border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const message = draft.trim();
            if (!message || talk.isPending) return;
            stop();
            setDraft('');
            talk.mutate(message);
          }}
        >
          <input
            aria-label={`Say something to ${character.name}`}
            placeholder={`Say something to ${character.name}`}
            value={draft}
            maxLength={1000}
            onChange={(e) => setDraft(e.target.value)}
            className={cn(field, 'h-10 min-w-0 flex-1 px-3')}
          />
          <Button
            type="submit"
            aria-label="Send"
            disabled={!draft.trim() || talk.isPending}
            className="bg-violet-600 text-white hover:bg-violet-500"
          >
            <Send className="h-4 w-4" />
          </Button>
        </form>
      </div>
    </div>
  );
}
