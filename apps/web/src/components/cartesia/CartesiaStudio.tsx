/** Voice Studio → Cartesia: clone a voice, change its accent, re-record part of a clip. */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';
import { AudioPlayer } from '@/components/AudioPlayer';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useCartesiaFeatures } from '@/hooks/useCartesiaFeatures';
import { getAudioContext } from '@/lib/audioBuffers';
import { base64ToBlob, blobToBase64, encodeWav, replaceRange, toMono } from '@/lib/wav';
import { CARTESIA_VOICES_KEY, CartesiaVoiceSelect } from './CartesiaVoiceSelect';

const CLONE_MAX_BYTES = 16 * 1024 * 1024;
/** How much of the recording on each side Cartesia hears, to match the voice and pace. */
const CONTEXT_SEC = 10;

export function CartesiaStudio() {
  const features = useCartesiaFeatures();
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {features.cloning && <CloneCard />}
      {features.accents && <AccentCard />}
      {features.repair && <RepairCard />}
    </div>
  );
}

const showError = (err: Error) => toast.error(err.message);

function CloneCard() {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const clone = useMutation({
    mutationFn: async () =>
      trpcClient.cartesia.cloneVoice.mutate({
        name: name.trim(),
        audioBase64: await blobToBase64(file!),
        mimeType: file!.type || 'audio/mpeg',
        voiceConsent: true,
      }),
    onSuccess: (voice) => {
      toast.success(`${voice.name} is ready to use`);
      setFile(null);
      setName('');
      setConsent(false);
      void queryClient.invalidateQueries({ queryKey: CARTESIA_VOICES_KEY });
    },
    onError: showError,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Clone a voice</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div>
          <Label htmlFor="cartesia-clone-file">Recording</Label>
          <Input
            key={file ? 'picked' : 'empty'}
            id="cartesia-clone-file"
            type="file"
            accept="audio/*"
            onChange={(e) => {
              const picked = e.target.files?.[0] ?? null;
              if (picked && picked.size > CLONE_MAX_BYTES) {
                toast.error('The recording must be under 16 MB');
                return;
              }
              if (picked) setFile(picked);
            }}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {file
              ? file.name
              : 'About 10 seconds of one person speaking clearly. It goes to your Cartesia account; LOAR keeps no copy.'}
          </p>
        </div>
        <div>
          <Label htmlFor="cartesia-clone-name">Voice name</Label>
          <Input
            id="cartesia-clone-name"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={consent} onCheckedChange={(v) => setConsent(v === true)} />
          This is my voice, or I have the speaker's permission to clone it.
        </label>
        <Button
          onClick={() => clone.mutate()}
          disabled={!file || !name.trim() || !consent || clone.isPending}
        >
          {clone.isPending && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
          Clone voice
        </Button>
      </CardContent>
    </Card>
  );
}

function AccentCard() {
  const queryClient = useQueryClient();
  const [voice, setVoice] = useState({ id: '', name: '' });
  const [accent, setAccent] = useState('');
  const { data: accents, error } = useQuery({
    queryKey: ['cartesia', 'accents'],
    queryFn: () => trpcClient.cartesia.accents.query(),
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const accentName = accents?.find((a) => a.id === accent)?.name;
  const add = useMutation({
    mutationFn: () =>
      trpcClient.cartesia.addAccent.mutate({
        voiceId: voice.id,
        accent,
        name: `${voice.name} (${accentName ?? accent})`.slice(0, 100),
      }),
    onSuccess: (made) => {
      toast.success(`${made.name} is ready to use`);
      void queryClient.invalidateQueries({ queryKey: CARTESIA_VOICES_KEY });
    },
    onError: showError,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Change an accent</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          Makes a new voice: the same speaker with another accent. Uses credits on your Cartesia
          account.
        </p>
        <CartesiaVoiceSelect
          label="Voice to change"
          value={voice.id}
          onChange={(id, v) => setVoice({ id, name: v?.name ?? id })}
        />
        {error ? (
          <p className="text-xs text-destructive">{error.message}</p>
        ) : (
          <select
            aria-label="Accent"
            value={accent}
            onChange={(e) => setAccent(e.target.value)}
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          >
            <option value="">Pick an accent…</option>
            {accents?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <Button onClick={() => add.mutate()} disabled={!voice.id || !accent || add.isPending}>
          {add.isPending && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
          Make voice
        </Button>
      </CardContent>
    </Card>
  );
}

interface Recording {
  name: string;
  samples: Float32Array;
  sampleRate: number;
  url: string;
}

function RepairCard() {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(1);
  const [text, setText] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const sourceUrl = recording?.url;
  useEffect(() => () => void (sourceUrl && URL.revokeObjectURL(sourceUrl)), [sourceUrl]);
  useEffect(() => () => void (resultUrl && URL.revokeObjectURL(resultUrl)), [resultUrl]);

  const seconds = recording ? recording.samples.length / recording.sampleRate : 0;
  const validRange = start >= 0 && end > start && end <= seconds && (start > 0 || end < seconds);

  async function open(file: File) {
    try {
      const buffer = await getAudioContext().decodeAudioData(await file.arrayBuffer());
      setRecording({
        name: file.name,
        samples: toMono(buffer),
        sampleRate: buffer.sampleRate,
        url: URL.createObjectURL(file),
      });
      setStart(0);
      setEnd(Math.min(1, Math.floor(buffer.duration * 10) / 10));
      setResultUrl(null);
    } catch {
      toast.error("That file can't be read as audio");
    }
  }

  const repair = useMutation({
    mutationFn: async () => {
      const { samples, sampleRate } = recording!;
      const cut = (from: number, to: number) => {
        const part = samples.slice(Math.round(from * sampleRate), Math.round(to * sampleRate));
        return part.length > 0 ? blobToBase64(encodeWav(part, sampleRate)) : undefined;
      };
      const out = await trpcClient.cartesia.repair.mutate({
        voiceId,
        text: text.trim(),
        leftBase64: await cut(Math.max(0, start - CONTEXT_SEC), start),
        rightBase64: await cut(end, Math.min(seconds, end + CONTEXT_SEC)),
      });
      const made = await getAudioContext().decodeAudioData(
        await base64ToBlob(out.audioBase64, out.contentType).arrayBuffer()
      );
      return encodeWav(replaceRange(samples, sampleRate, start, end, toMono(made)), sampleRate);
    },
    onSuccess: (wav) => setResultUrl(URL.createObjectURL(wav)),
    onError: showError,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Fix part of a recording</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Input
          type="file"
          accept="audio/*"
          aria-label="Recording to fix"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void open(file);
          }}
        />
        {recording && (
          <>
            <AudioPlayer src={recording.url} title={recording.name} compact />
            <div className="grid grid-cols-2 gap-3">
              <Seconds label="Replace from (sec)" value={start} max={seconds} onChange={setStart} />
              <Seconds label="to (sec)" value={end} max={seconds} onChange={setEnd} />
            </div>
            {!validRange && (
              <p className="text-xs text-destructive">
                Pick a part inside the recording ({seconds.toFixed(1)}s long) that leaves some of it
                in place.
              </p>
            )}
            <div>
              <Label htmlFor="repair-text">What it should say instead</Label>
              <Textarea
                id="repair-text"
                rows={2}
                maxLength={1000}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
            <CartesiaVoiceSelect
              label="Voice of the speaker"
              value={voiceId}
              onChange={(id) => setVoiceId(id)}
            />
            <p className="text-xs text-muted-foreground">
              For a seamless fix, use the voice that made the recording, or a clone of the speaker.
            </p>
            <Button
              onClick={() => repair.mutate()}
              disabled={!validRange || !text.trim() || !voiceId || repair.isPending}
            >
              {repair.isPending && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
              Replace this part
            </Button>
          </>
        )}
        {resultUrl && (
          <>
            <AudioPlayer src={resultUrl} title="Fixed recording" compact />
            <a href={resultUrl} download="fixed.wav" className="text-sm text-primary underline">
              Download WAV
            </a>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Seconds(props: {
  label: string;
  value: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="text-xs">
      {props.label}
      <Input
        type="number"
        min={0}
        max={props.max}
        step={0.1}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  );
}
