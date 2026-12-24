/**
 * Voice engine picker for the Voice tab: cloud voices (Standard or Pro) or a free engine on
 * the user's own GPU — Kokoro (preset voices) or Chatterbox (copies a voice
 * from an uploaded clip). Own-GPU voice never runs on a shared GPU.
 */
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cpu, Loader2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';
import { uploadFile } from '@/lib/upload-file';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export type VoiceEngine = 'elevenlabs' | 'kokoro-82m' | 'chatterbox';

export interface LocalVoiceState {
  engine: VoiceEngine;
  kokoroVoice: string;
  sampleUrl: string | null;
  sampleName: string | null;
  consent: boolean;
}

export const DEFAULT_LOCAL_VOICE: LocalVoiceState = {
  engine: 'elevenlabs',
  kokoroVoice: 'af_heart',
  sampleUrl: null,
  sampleName: null,
  consent: false,
};

/** Why the Synthesize button is off for a local engine, or null when it can run. */
export function localVoiceBlocker(s: LocalVoiceState): string | null {
  if (s.engine === 'chatterbox' && s.sampleUrl && !s.consent) {
    return 'Confirm you have the right to use this voice';
  }
  return null;
}

const ENGINE_LABEL: Record<VoiceEngine, string> = {
  elevenlabs: 'Cloud voice',
  'kokoro-82m': 'Kokoro · My GPU',
  chatterbox: 'Chatterbox · My GPU',
};

export function useLocalVoices(enabled: boolean) {
  return useQuery({
    queryKey: ['voice', 'localVoices'],
    queryFn: () => trpcClient.voice.localVoices.query(),
    enabled,
    refetchInterval: enabled ? 30_000 : false,
  });
}

export function LocalVoiceControls({
  value,
  onChange,
  enabled,
}: {
  value: LocalVoiceState;
  onChange: (next: LocalVoiceState) => void;
  enabled: boolean;
}) {
  const { data } = useLocalVoices(enabled);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<LocalVoiceState>) => onChange({ ...value, ...patch });
  const readyOf = (id: VoiceEngine) => data?.models.find((m) => m.id === id)?.ready ?? false;
  const local = value.engine !== 'elevenlabs';

  const pickSample = async (file: File) => {
    if (!file.type.startsWith('audio/')) {
      toast.error('Pick an audio file (MP3, WAV, FLAC or OGG).');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      toast.error('Keep the sample under 20 MB. 10 to 30 seconds of clear speech is plenty.');
      return;
    }
    setUploading(true);
    try {
      const manifest = await uploadFile(file);
      const url = manifest.uploads.find((u) => u.url)?.url;
      if (!url) throw new Error('Upload returned no URL');
      set({ sampleUrl: url, sampleName: file.name, consent: false });
    } catch (err) {
      toast.error(`Upload failed: ${(err as Error).message}`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={value.engine} onValueChange={(v) => set({ engine: v as VoiceEngine })}>
        <SelectTrigger className="h-8 w-auto min-w-[150px] rounded-full text-xs" title="Engine">
          {local && <Cpu className="h-3.5 w-3.5 text-violet-400" />}
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(ENGINE_LABEL) as VoiceEngine[]).map((id) => (
            <SelectItem key={id} value={id}>
              {ENGINE_LABEL[id]}
              {id !== 'elevenlabs' && (
                <span className="ml-2 text-[10px] text-muted-foreground">
                  {readyOf(id) ? 'Free' : 'not set up'}
                </span>
              )}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {value.engine === 'kokoro-82m' && (
        <Select value={value.kokoroVoice} onValueChange={(v) => set({ kokoroVoice: v })}>
          <SelectTrigger className="h-8 w-auto min-w-[140px] rounded-full text-xs" title="Voice">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(data?.kokoroVoices ?? []).map((v) => (
              <SelectItem key={v.id} value={v.id}>
                {v.name} · {v.accent} {v.gender}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {value.engine === 'chatterbox' && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void pickSample(f);
            }}
          />
          {value.sampleUrl ? (
            <span className="flex items-center gap-1 rounded-full border px-3 py-1 text-xs">
              {value.sampleName ?? 'Voice sample'}
              <button
                type="button"
                aria-label="Remove voice sample"
                onClick={() => set({ sampleUrl: null, sampleName: null, consent: false })}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="flex h-8 items-center gap-1 rounded-full border px-3 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              title="10 to 30 seconds of one person speaking clearly. Without one, Chatterbox uses its own voice."
            >
              {uploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              Voice to copy (optional)
            </button>
          )}
          {value.sampleUrl && (
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={value.consent}
                onChange={(e) => set({ consent: e.target.checked })}
              />
              This is my voice, or I have permission to use it
            </label>
          )}
        </>
      )}

      {local && data && !readyOf(value.engine) && (
        <p className="w-full text-[11px] text-muted-foreground">
          Runs free on your own GPU. On that computer run{' '}
          <code className="rounded bg-muted px-1">
            loar gpu voice install {value.engine === 'kokoro-82m' ? 'kokoro' : 'chatterbox'}
          </code>
          , then restart <code className="rounded bg-muted px-1">loar gpu start</code>.
        </p>
      )}
    </div>
  );
}
