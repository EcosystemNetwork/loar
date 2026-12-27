/**
 * One conversation with a character as they are at one point in the story. The
 * server only gives the character what they would know by then. It lives in
 * this component: give it a new `key` to start over.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertCircle, Loader2, Mic, Send, Square, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { trpcClient } from '@/utils/trpc';
import type { Cast } from './CharacterChat';
import { canListen, useListen } from './useListen';
import { canUseDeviceVoice, useSpeech, type SpeechMode } from './useSpeech';

interface Line {
  who: 'visitor' | 'character';
  text: string;
}

/** The server takes at most 30. */
const HISTORY = 20;
export const field =
  'rounded-md border border-border bg-muted px-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500/60';

type Character = Cast['characters'][number];

export function SpeechSelect({
  character,
  mode,
  onChange,
}: {
  character: Character;
  mode: SpeechMode;
  onChange: (mode: SpeechMode) => void;
}) {
  return (
    <label className="block text-xs text-muted-foreground">
      Voice
      <select
        value={mode}
        onChange={(e) => onChange(e.target.value as SpeechMode)}
        className={cn(field, 'mt-1 block h-10 w-full')}
      >
        <option value="off">Off</option>
        {canUseDeviceVoice() && <option value="device">Your device's voice (free)</option>}
        {character.voice && (
          <option value="character">{character.name}'s voice (your key or credits)</option>
        )}
      </select>
    </label>
  );
}

const LISTEN_KEY = 'loar:listen-with';
function savedListenWith(): string {
  try {
    return localStorage.getItem(LISTEN_KEY) ?? 'auto';
  } catch {
    return 'auto';
  }
}

/** Which speech provider writes down what the user says. */
function ListenSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { data: options = [] } = useQuery({
    queryKey: ['listen-options'],
    queryFn: () => trpcClient.voice.listenOptions.query(),
  });
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pb-3 text-xs text-muted-foreground">
      <label className="flex items-center gap-2">
        Microphone
        <select
          value={options.some((o) => o.modelId === value) ? value : 'auto'}
          onChange={(e) => {
            onChange(e.target.value);
            try {
              localStorage.setItem(LISTEN_KEY, e.target.value);
            } catch {
              // Private browsing: it lasts until the page is closed.
            }
          }}
          className={cn(field, 'h-8 text-xs')}
        >
          <option value="auto">Automatic</option>
          {options.map((o) => (
            <option key={o.modelId} value={o.modelId} disabled={!o.usable}>
              {o.name}
              {!o.usable && ' (add your key)'}
            </option>
          ))}
        </select>
      </label>
      <a href="/settings/api-keys" className="text-violet-500 underline">
        Add a key
      </a>
    </div>
  );
}

export function Conversation({
  universeId,
  character,
  at,
  mode,
}: {
  universeId: string;
  character: Character;
  at: string;
  mode: SpeechMode;
}) {
  const [lines, setLines] = useState<Line[]>(
    character.greeting ? [{ who: 'character', text: character.greeting }] : []
  );
  const [draft, setDraft] = useState('');
  const { speak, stop, error: speechError } = useSpeech();
  const end = useRef<HTMLDivElement>(null);
  const started = lines.some((l) => l.who === 'visitor');

  const talk = useMutation({
    mutationFn: (message: string) =>
      trpcClient.showrunner.talk.mutate({
        universeId,
        characterId: character.id,
        at,
        message,
        history: lines.slice(-HISTORY),
      }),
  });

  const [listenWith, setListenWith] = useState(savedListenWith);
  const mic = useListen((text) => send(text.slice(0, 1_000)), listenWith);

  function send(message: string) {
    stop();
    setDraft('');
    // Passed here, not to useMutation, so a reply that comes after this
    // conversation was closed isn't spoken.
    talk.mutate(message, {
      onSuccess: ({ reply }) => {
        setLines((l) => [
          ...l,
          { who: 'visitor', text: message },
          { who: 'character', text: reply },
        ]);
        void speak(reply, mode, character.voice);
      },
      // Give the words back so they can be sent again.
      onError: () => setDraft((d) => d || message),
    });
  }

  useEffect(() => {
    if (started || talk.isPending) end.current?.scrollIntoView?.({ block: 'nearest' });
  }, [lines, started, talk.isPending]);

  // Switching the voice off, or to another one, cuts the line being spoken.
  useEffect(() => stop, [mode, stop]);

  return (
    <div className="flex min-h-[24rem] flex-col rounded-lg border border-violet-500/30 bg-violet-500/5">
      <div
        role="log"
        aria-label={`Conversation with ${character.name}`}
        className="max-h-[60vh] flex-1 space-y-3 overflow-y-auto p-4"
      >
        {!started && !talk.isPending && (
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
                <span className="sr-only">{line.who === 'visitor' ? 'You' : character.name}: </span>
                {line.text}
              </p>
              {line.who === 'character' && mode !== 'off' && (
                <button
                  type="button"
                  aria-label="Play again"
                  onClick={() => void speak(line.text, mode, character.voice)}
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
            {!started
              ? `Working out what ${character.name} knows by now. This takes a few seconds…`
              : `${character.name} is thinking…`}
          </p>
        )}
        <div ref={end} />
      </div>
      {(talk.error || mic.error || speechError) && (
        <p role="alert" className="flex items-start gap-2 px-4 pb-2 text-xs text-destructive">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {talk.error?.message ?? mic.error ?? speechError}
        </p>
      )}
      <form
        className="flex gap-2 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          const message = draft.trim();
          if (!message || talk.isPending) return;
          mic.cancel();
          send(message);
        }}
      >
        <input
          aria-label={`Say something to ${character.name}`}
          placeholder={
            mic.status === 'listening'
              ? 'Listening…'
              : mic.status === 'writing'
                ? 'Writing down what you said…'
                : `Say something to ${character.name}`
          }
          value={draft}
          maxLength={1000}
          onChange={(e) => setDraft(e.target.value)}
          className={cn(field, 'h-10 min-w-0 flex-1 px-3')}
        />
        {canListen() && (
          <Button
            type="button"
            variant="outline"
            aria-label={mic.status === 'listening' ? 'Stop and send' : `Talk to ${character.name}`}
            aria-pressed={mic.status === 'listening'}
            disabled={talk.isPending || mic.status === 'writing'}
            onClick={() => {
              if (mic.status === 'listening') return mic.finish();
              // Or the microphone would hear the character.
              stop();
              void mic.start();
            }}
          >
            {mic.status === 'listening' ? (
              <Square className="h-4 w-4 text-destructive" />
            ) : mic.status === 'writing' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </Button>
        )}
        <Button
          type="submit"
          aria-label="Send"
          disabled={!draft.trim() || talk.isPending}
          className="bg-violet-600 text-white hover:bg-violet-500"
        >
          <Send className="h-4 w-4" />
        </Button>
      </form>
      {canListen() && <ListenSelect value={listenWith} onChange={setListenWith} />}
    </div>
  );
}
