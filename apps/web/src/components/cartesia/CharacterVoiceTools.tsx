/**
 * Cartesia tools for a character: its voice and how its name is said (owner, in
 * the entry studio), and talking to it (anyone signed in, on its wiki page).
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, MessageCircle, Mic, Send, Square } from 'lucide-react';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useCartesiaFeatures } from '@/hooks/useCartesiaFeatures';
import { useRecorder } from '@/hooks/useRecorder';
import { base64ToBlob, blobToBase64 } from '@/lib/wav';
import { CartesiaVoiceSelect, type CartesiaVoice } from './CartesiaVoiceSelect';

const CHARACTER_KINDS = ['person', 'species'];
const showError = (err: Error) => toast.error(err.message);

interface Props {
  entityId: string;
  entityName: string;
  entityKind: string;
  universeId: string | null;
  isOwner: boolean;
  signedIn: boolean;
}

export function CharacterVoiceTools(props: Props) {
  const features = useCartesiaFeatures();
  if (!CHARACTER_KINDS.includes(props.entityKind)) return null;
  const { universeId } = props;
  return (
    <>
      {props.isOwner && universeId && features.sceneVoices && (
        <AssignVoice {...props} universeId={universeId} />
      )}
      {props.isOwner && universeId && features.pronunciation && (
        <SayName name={props.entityName} universeId={universeId} />
      )}
      {props.signedIn && features.characterChat && (
        // Keyed so one character's conversation never carries over to the next.
        <Talk key={props.entityId} entityId={props.entityId} name={props.entityName} />
      )}
    </>
  );
}

function AssignVoice({ entityId, entityName, universeId }: Props & { universeId: string }) {
  const queryClient = useQueryClient();
  const [voice, setVoice] = useState<CartesiaVoice | null>(null);
  const assign = useMutation({
    mutationFn: (v: CartesiaVoice) =>
      trpcClient.sceneAudio.assignCartesiaVoice.mutate({
        universeId,
        characterName: entityName.slice(0, 100),
        castMemberId: entityId,
        voiceId: v.id,
        voiceName: v.name,
        gender: v.gender ?? undefined,
      }),
    onSuccess: (_, v) => {
      toast.success(`${entityName} now speaks with ${v.name}`);
      void queryClient.invalidateQueries({ queryKey: ['voice-profiles', universeId] });
    },
    onError: showError,
  });
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Cartesia voice</CardTitle>
      </CardHeader>
      <CardContent className="flex gap-2">
        <CartesiaVoiceSelect
          label={`Cartesia voice for ${entityName}`}
          value={voice?.id ?? ''}
          onChange={(_, v) => setVoice(v ?? null)}
        />
        <Button
          size="sm"
          className="h-9"
          disabled={!voice || assign.isPending}
          onClick={() => voice && assign.mutate(voice)}
        >
          Use this voice
        </Button>
      </CardContent>
    </Card>
  );
}

function SayName({ name, universeId }: { name: string; universeId: string }) {
  const queryClient = useQueryClient();
  const queryKey = ['cartesia', 'pronunciations', universeId];
  const [draft, setDraft] = useState<string | null>(null);
  const { data, isError } = useQuery({
    queryKey,
    queryFn: () => trpcClient.cartesia.pronunciations.query({ universeId }),
    retry: false,
  });
  const saved = data?.find((e) => e.text.toLowerCase() === name.toLowerCase())?.sayAs ?? '';
  const value = draft ?? saved;
  const save = useMutation({
    mutationFn: () =>
      trpcClient.cartesia.setPronunciation.mutate({ universeId, text: name, sayAs: value.trim() }),
    onSuccess: (entries) => {
      queryClient.setQueryData(queryKey, entries);
      setDraft(null);
      toast.success(value.trim() ? 'Pronunciation saved' : 'Pronunciation removed');
    },
    onError: showError,
  });
  // The owner of a page isn't always on the universe's team.
  if (isError || name.length > 80) return null;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">How to say “{name}”</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex gap-2">
          <Input
            aria-label={`How to say ${name}`}
            value={value}
            maxLength={160}
            placeholder="Spell it how it sounds, like kay-LIN"
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button
            size="sm"
            className="h-9"
            disabled={value.trim() === saved || save.isPending}
            onClick={() => save.mutate()}
          >
            Save
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Cartesia voices use this everywhere in the universe.
        </p>
      </CardContent>
    </Card>
  );
}

interface Turn {
  role: 'user' | 'assistant';
  content: string;
}
const HISTORY_TURNS = 12;

function Talk({ entityId, name }: { entityId: string; name: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [message, setMessage] = useState('');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const recorder = useRecorder();
  useEffect(() => () => void (audioUrl && URL.revokeObjectURL(audioUrl)), [audioUrl]);

  const talk = useMutation({
    mutationFn: async (said: string | Blob) =>
      trpcClient.cartesia.talk.mutate({
        entityId,
        history: turns.slice(-HISTORY_TURNS),
        ...(typeof said === 'string'
          ? { message: said }
          : { audioBase64: await blobToBase64(said), mimeType: said.type }),
      }),
    onSuccess: (out) => {
      setTurns((prev) => [
        ...prev,
        { role: 'user', content: out.heard },
        { role: 'assistant', content: out.reply },
      ]);
      setMessage('');
      setAudioUrl(URL.createObjectURL(base64ToBlob(out.audioBase64, out.contentType)));
    },
    onError: showError,
  });

  async function toggleMic() {
    try {
      if (!recorder.recording) return await recorder.start();
      const blob = await recorder.stop();
      if (blob) talk.mutate(blob);
    } catch (err) {
      showError(err as Error);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <MessageCircle className="size-4" /> Talk to {name}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {turns.length > 0 && (
          <ul className="max-h-64 space-y-2 overflow-y-auto text-sm" aria-live="polite">
            {turns.map((t, i) => (
              <li key={i}>
                <span className="font-medium">{t.role === 'user' ? 'You' : name}:</span> {t.content}
              </li>
            ))}
          </ul>
        )}
        {audioUrl && <audio src={audioUrl} controls autoPlay className="w-full" />}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (message.trim() && !talk.isPending) talk.mutate(message.trim());
          }}
        >
          <Input
            aria-label={`Message to ${name}`}
            value={message}
            maxLength={1000}
            placeholder={recorder.recording ? 'Listening…' : 'Say something…'}
            disabled={recorder.recording}
            onChange={(e) => setMessage(e.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={talk.isPending}
            aria-label={recorder.recording ? 'Stop and send' : 'Speak'}
            onClick={() => void toggleMic()}
          >
            {recorder.recording ? <Square className="size-4" /> : <Mic className="size-4" />}
          </Button>
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={!message.trim() || talk.isPending || recorder.recording}
          >
            {talk.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Send className="size-4" />
            )}
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">
          {name} is an AI character. What it says is made up and isn't part of the official story.
        </p>
      </CardContent>
    </Card>
  );
}
