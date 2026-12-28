/**
 * Hands-free spoken conversation with a character. Shown only while the admin
 * "Talk to characters" switch is on.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Hand, Loader2, Mic, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useCharacterTalk, type TalkStatus } from '@/hooks/useCharacterTalk';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';

const AUTO_VOICE = 'auto';

function statusLabel(status: TalkStatus, name: string): string {
  switch (status) {
    case 'starting':
      return 'Starting…';
    case 'listening':
      return 'Listening. Just start talking';
    case 'hearing':
      return 'Hearing you…';
    case 'thinking':
      return `${name} is thinking…`;
    case 'speaking':
      return `${name} is speaking…`;
    default:
      return 'Not started';
  }
}

export function CharacterTalk({
  universeId,
  entityId,
  name,
}: {
  universeId: string;
  entityId: string;
  name: string;
}) {
  const [voice, setVoice] = useState(AUTO_VOICE);
  const { status, lines, error, level, start, stop, interrupt } = useCharacterTalk({
    universeId,
    entityId,
    voiceId: voice === AUTO_VOICE ? undefined : voice,
  });
  const { data: capabilities } = useQuery({
    queryKey: ['voice-capabilities'],
    queryFn: () => trpcClient.voice.capabilities.query(),
    staleTime: 5 * 60_000,
  });
  const { data: price } = useQuery({
    queryKey: ['character-talk-price'],
    queryFn: () => trpcClient.director.characterTalkPrice.query(),
    staleTime: Infinity,
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const active = status !== 'idle';

  return (
    <div className="flex flex-col gap-3 pt-2">
      <div className="flex min-h-8 items-center justify-between gap-3 text-xs">
        <span className="text-muted-foreground" role="status">
          {statusLabel(status, name)}
        </span>
        {(status === 'listening' || status === 'hearing') && (
          <span className="h-1.5 w-20 overflow-hidden rounded bg-muted" aria-hidden>
            <span
              className="block h-full bg-primary"
              style={{ width: `${Math.min(100, level * 400)}%` }}
            />
          </span>
        )}
      </div>

      <div
        ref={scrollRef}
        className="flex max-h-64 min-h-28 flex-col gap-2 overflow-y-auto rounded border border-border bg-card/50 p-3 text-sm"
      >
        {lines.length === 0 ? (
          <p className="text-muted-foreground">
            Say hello to {name}. When you stop talking, they’ll answer.
          </p>
        ) : (
          lines.map((line) => (
            <p key={line.id}>
              <span className="font-medium">{line.role === 'user' ? 'You' : name}: </span>
              <span className={line.role === 'user' ? 'text-muted-foreground' : undefined}>
                {line.text}
              </span>
            </p>
          ))
        )}
      </div>

      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select value={voice} onValueChange={setVoice}>
          <SelectTrigger className="h-9 w-40" aria-label="Voice">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTO_VOICE}>Default voice</SelectItem>
            {(capabilities?.standardVoices ?? []).map((v) => (
              <SelectItem key={v.id} value={v.id}>
                {v.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {active ? (
          <div className="flex gap-2">
            {status === 'speaking' && (
              <Button variant="outline" onClick={interrupt}>
                <Hand className="mr-1.5 size-4" /> Interrupt
              </Button>
            )}
            <Button variant="destructive" onClick={stop}>
              <Square className="mr-1.5 size-4" /> End
            </Button>
          </div>
        ) : (
          <Button onClick={() => void start()}>
            <Mic className="mr-1.5 size-4" />
            {lines.length > 0 || error ? 'Start again' : 'Start talking'}
          </Button>
        )}
        {status === 'thinking' && <Loader2 className="size-4 animate-spin" aria-hidden />}
      </div>
      {price && (
        <p className="text-xs text-muted-foreground">
          Each reply costs up to {price.maxCreditsPerTurn} credits, or nothing if you use your own
          Deepgram and Google keys.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {name} is played by AI. Your voice is sent to our speech provider to be transcribed, and
        LOAR doesn’t save the conversation.
      </p>
    </div>
  );
}

/** "Talk to X" on a character's page. Renders nothing while the switch is off. */
export function TalkToCharacterButton(props: {
  universeId: string;
  entityId: string;
  name: string;
}) {
  const { characterTalkEnabled } = useFeatureFlags();
  const { isAuthenticated } = useWalletAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  if (!characterTalkEnabled) return null;
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          if (isAuthenticated) setOpen(true);
          else void navigate({ to: '/login', search: { redirect: window.location.pathname } });
        }}
      >
        <Mic className="mr-1.5 size-4" /> Talk to {props.name}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Talk to {props.name}</DialogTitle>
            <DialogDescription>
              A spoken conversation, based on what {props.name} knows in this universe.
            </DialogDescription>
          </DialogHeader>
          <CharacterTalk {...props} />
        </DialogContent>
      </Dialog>
    </>
  );
}
