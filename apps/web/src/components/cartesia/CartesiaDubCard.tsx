/** Dub from captions: pick a caption project, voices and languages. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';
import { LANG_NAMES } from '@/components/voice-studio/voice-studio.types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { CartesiaVoiceSelect } from './CartesiaVoiceSelect';

type DubInput = Parameters<typeof trpcClient.multilingualDub.createWithCartesia.mutate>[0];
type Lang = DubInput['targetLangs'][number];
const MAX_LANGS = 5;

export function CartesiaDubCard({ episodeId }: { episodeId?: string }) {
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [speakerVoices, setSpeakerVoices] = useState<Record<string, string>>({});
  const [langs, setLangs] = useState<Lang[]>(['es']);

  const { data: projects } = useQuery({
    queryKey: ['captions', 'list', episodeId ?? null, 'dub'],
    queryFn: () => trpcClient.captions.list.query({ limit: 50, episodeId }),
  });
  const { data: project } = useQuery({
    queryKey: ['captions', 'get', projectId],
    queryFn: () => trpcClient.captions.get.query({ captionProjectId: projectId }),
    enabled: !!projectId,
  });
  const { data: supported } = useQuery({
    queryKey: ['multilingualDub', 'languages'],
    queryFn: () => trpcClient.multilingualDub.supportedLanguages.query(),
  });
  const ready = (projects ?? []).filter((p) => p.segmentCount > 0);
  const speakers = [
    ...new Set((project?.segments ?? []).flatMap((s) => (s.speaker ? [s.speaker] : []))),
  ];

  const create = useMutation({
    mutationFn: () =>
      trpcClient.multilingualDub.createWithCartesia.mutate({
        captionProjectId: projectId,
        targetLangs: langs,
        voiceId,
        speakerVoices: Object.fromEntries(Object.entries(speakerVoices).filter(([, v]) => v)),
        episodeId,
      }),
    onSuccess: (res) => {
      toast.success(`Started ${res.jobs.length} dub${res.jobs.length === 1 ? '' : 's'}`);
      void queryClient.invalidateQueries({ queryKey: ['multilingualDub', 'list'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Globe className="size-4" /> Dub from captions with Cartesia
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          Translates your captions with your Google AI key and speaks them on the original timing.
          You get a voice track per language, without music or effects. Up to 10 minutes.
        </p>
        {projects && ready.length === 0 ? (
          <p className="text-sm">Make captions in the Captions tab first.</p>
        ) : (
          <select
            aria-label="Captions to dub"
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              setSpeakerVoices({});
            }}
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          >
            <option value="">Pick captions…</option>
            {ready.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        )}
        <CartesiaVoiceSelect
          label={speakers.length > 1 ? 'Voice for everyone else' : 'Voice'}
          value={voiceId}
          onChange={(id) => setVoiceId(id)}
        />
        {speakers.length > 1 &&
          speakers.map((s) => (
            <div key={s} className="flex items-center gap-2 text-sm">
              <span className="w-24 shrink-0 truncate">{s}</span>
              <CartesiaVoiceSelect
                label={`Voice for ${s}`}
                emptyLabel="Same as above"
                value={speakerVoices[s] ?? ''}
                onChange={(id) => setSpeakerVoices((v) => ({ ...v, [s]: id }))}
              />
            </div>
          ))}
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
          {(supported?.cartesiaLanguages ?? []).map((l) => {
            const on = langs.includes(l);
            return (
              <label key={l} className="flex items-center gap-2 px-2 py-1 text-sm">
                <Checkbox
                  checked={on}
                  disabled={!on && langs.length >= MAX_LANGS}
                  onCheckedChange={() =>
                    setLangs((prev) => (on ? prev.filter((x) => x !== l) : [...prev, l]))
                  }
                />
                {LANG_NAMES[l] ?? l}
              </label>
            );
          })}
        </div>
        <Button
          onClick={() => create.mutate()}
          disabled={!projectId || !voiceId || langs.length === 0 || create.isPending}
        >
          {create.isPending && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
          Dub to {langs.length} language{langs.length === 1 ? '' : 's'}
        </Button>
      </CardContent>
    </Card>
  );
}
