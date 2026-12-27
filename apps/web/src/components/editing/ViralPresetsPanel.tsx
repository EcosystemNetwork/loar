/**
 * Viral Presets Panel — one-click trick shots and branded camera/style/shot combos.
 *
 * Loads the preset catalog from `sceneControls.listViralPresets` and renders
 * it as a grid of preview cards (looping clip when the preset has one).
 * Clicking a card asks `sceneControls.prepareViralPreset` for generate-ready
 * params (prompt, camera, style, and the preset's tuned model when it's
 * available) and fires `generation.generate` (image_to_video if an image is
 * loaded in the editor, text_to_video otherwise).
 *
 * The Effects tab lists subject effects (inflate, melt, hug, age-up, restyle…)
 * from `sceneControls.listEffects`. Effects are model-agnostic prompt recipes;
 * the model picker runs any look or effect on any video model the user has a
 * key for (blank = auto routing / the preset's tuned model).
 *
 * VFX presets are surfaced on the card for transparency but applied as a
 * post-processing step downstream — the actual ffmpeg composite worker is
 * not live yet; the viral preset still controls camera + style + shot
 * through the prompt-expansion path, which is the dominant visual effect.
 */

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { resolveVideoResult } from '@/lib/generation-job';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Loader2, Sparkles, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { ModelSelector } from '@/components/ModelSelector';

interface ViralPresetsPanelProps {
  imageUrl: string | null;
  onComplete: (videoUrl: string) => void;
}

type ViralPresetListItem = {
  kind: 'look' | 'effect';
  id: string;
  label: string;
  tagline: string;
  category: string;
  previewUrl: string | null;
  cameraLabel: string;
  styleLabel: string;
  shotLabel: string;
  vfxLabels: string[];
};

const CATEGORY_TINT: Record<string, string> = {
  trick: 'bg-orange-500/10 text-orange-300 border-orange-500/30',
  action: 'bg-red-500/10 text-red-300 border-red-500/30',
  cinematic: 'bg-violet-500/10 text-violet-300 border-violet-500/30',
  social: 'bg-pink-500/10 text-pink-300 border-pink-500/30',
  noir: 'bg-muted-foreground/10 text-foreground/80 border-muted-foreground/30',
  fantasy: 'bg-violet-500/10 text-violet-300 border-violet-500/30',
  horror: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  retro: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30',
  documentary: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  // Effects
  transform: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30',
  physics: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30',
  together: 'bg-rose-500/10 text-rose-300 border-rose-500/30',
  character: 'bg-lime-500/10 text-lime-300 border-lime-500/30',
  restyle: 'bg-purple-500/10 text-purple-300 border-purple-500/30',
  magic: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
  party: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/30',
};

type EffectListItem = {
  id: string;
  label: string;
  tagline: string;
  category: string;
  pair?: boolean;
  durationSec: number;
  cameraLabel: string;
  styleLabel: string | null;
};

export function ViralPresetsPanel({ imageUrl, onComplete }: ViralPresetsPanelProps) {
  const { generationEnabled } = useFeatureFlags();
  const [kind, setKind] = useState<'look' | 'effect'>('effect');
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [prompt, setPrompt] = useState('');
  const [modelId, setModelId] = useState('');
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const mode = imageUrl ? 'image_to_video' : 'text_to_video';

  const { data: looks, isLoading: looksLoading } = useQuery<ViralPresetListItem[]>({
    queryKey: ['sceneControls', 'viralPresets'],
    queryFn: async () =>
      (
        (await trpcClient.sceneControls.listViralPresets.query()) as Omit<
          ViralPresetListItem,
          'kind'
        >[]
      ).map((p) => ({ ...p, kind: 'look' as const })),
    staleTime: 5 * 60 * 1000,
  });

  const { data: effects, isLoading: effectsLoading } = useQuery<ViralPresetListItem[]>({
    queryKey: ['sceneControls', 'effects'],
    queryFn: async () =>
      ((await trpcClient.sceneControls.listEffects.query()) as EffectListItem[]).map((e) => ({
        kind: 'effect' as const,
        id: e.id,
        label: e.label,
        tagline: e.pair ? `${e.tagline} (needs 2 people)` : e.tagline,
        category: e.category,
        previewUrl: null,
        cameraLabel: e.styleLabel ?? e.cameraLabel,
        styleLabel: e.styleLabel ?? '',
        shotLabel: '',
        vfxLabels: [],
      })),
    staleTime: 5 * 60 * 1000,
  });

  const presets = kind === 'effect' ? effects : looks;
  const isLoading = kind === 'effect' ? effectsLoading : looksLoading;

  const apply = useMutation({
    mutationFn: async (item: ViralPresetListItem) => {
      const userPrompt = prompt.trim() || undefined;
      const chosenModel = modelId || undefined;
      const prepared: any =
        item.kind === 'effect'
          ? await trpcClient.sceneControls.prepareEffect.query({
              id: item.id,
              mode,
              userPrompt,
              audio: true,
              modelId: chosenModel,
            })
          : await trpcClient.sceneControls.prepareViralPreset.query({
              id: item.id,
              mode,
              userPrompt,
              durationSec: 5,
              modelId: chosenModel,
            });
      if (!prepared) throw new Error('Preset not found');
      const durationSec = prepared.durationSec ?? 5;

      const r: any = await trpcClient.generation.generate.mutate({
        prompt: prepared.prompt,
        negativePrompt: prepared.negativePrompt,
        mode,
        imageUrl: imageUrl || undefined,
        durationSec,
        resolution: prepared.resolution,
        aspectRatio: '16:9',
        audio: Boolean(prepared.audio),
        routingMode: prepared.routingMode,
        selectedModelId: prepared.routingMode === 'manual' ? prepared.selectedModelId : undefined,
        cameraPreset: prepared.cameraPreset,
        cameraIntensity: prepared.cameraIntensity,
        stylePreset: prepared.stylePreset,
      });
      // Queued jobs come back as an id — wait for the finished video.
      return { ...r, videoUrl: await resolveVideoResult(r) };
    },
    onMutate: (item: ViralPresetListItem) => setGeneratingId(item.id),
    onSuccess: (r: any) => {
      const url = r?.videoUrl;
      if (!url) {
        toast.error('No video returned');
        return;
      }
      toast.success(kind === 'effect' ? 'Effect applied' : 'Viral preset applied');
      onComplete(url);
    },
    onError: (err: any) => toast.error(err?.message || 'Generation failed'),
    onSettled: () => setGeneratingId(null),
  });

  const categories = ['all', ...Array.from(new Set((presets || []).map((p) => p.category)))];
  const visible =
    activeCategory === 'all'
      ? presets || []
      : (presets || []).filter((p) => p.category === activeCategory);

  return (
    <div className="space-y-3">
      <Card className="p-3 border-fuchsia-500/30 bg-gradient-to-br from-fuchsia-500/5 to-violet-500/5">
        <div className="flex items-start gap-2">
          <Sparkles className="h-4 w-4 text-orange-400 mt-0.5" />
          <div className="flex-1">
            <p className="text-xs font-medium">One-click viral looks</p>
            <p className="text-[10px] text-muted-foreground">
              {!generationEnabled
                ? 'AI generation is temporarily disabled. Check back soon.'
                : imageUrl
                  ? 'Click a preset to animate your image with that vibe.'
                  : 'Load an image in the Input tab to animate it, or click a preset for text-to-video.'}
            </p>
          </div>
        </div>
      </Card>

      <div className="flex gap-1.5">
        {(['effect', 'look'] as const).map((k) => (
          <Button
            key={k}
            variant={kind === k ? 'default' : 'outline'}
            size="sm"
            className="h-7 flex-1 text-[11px]"
            onClick={() => {
              setKind(k);
              setActiveCategory('all');
            }}
          >
            {k === 'effect' ? 'Effects' : 'Looks'}
          </Button>
        ))}
      </div>

      <ModelSelector
        type="video"
        value={modelId}
        onChange={setModelId}
        task={mode}
        showAuto
        compact
        label="Model (any; Auto picks for you)"
      />

      <div>
        <label className="text-xs text-muted-foreground mb-1.5 block">
          {kind === 'effect' ? 'Subject (optional)' : 'Prompt override (optional)'}
        </label>
        <Input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            kind === 'effect'
              ? imageUrl
                ? 'Describe who is in the image (optional)'
                : 'Who or what the effect happens to (blank = demo subject)'
              : "Leave blank to use the preset's built-in prompt"
          }
          className="h-8 text-xs"
        />
      </div>

      <div className="flex gap-1.5 flex-wrap">
        {categories.map((c) => (
          <Button
            key={c}
            variant={activeCategory === c ? 'default' : 'outline'}
            size="sm"
            className="h-7 px-2.5 capitalize text-[11px]"
            onClick={() => setActiveCategory(c)}
          >
            {c}
          </Button>
        ))}
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {visible.map((p) => (
            <PresetCard
              key={p.id}
              preset={p}
              disabled={!generationEnabled}
              busy={generatingId === p.id}
              pending={apply.isPending}
              onApply={() => apply.mutate(p)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PresetCard({
  preset: p,
  disabled,
  busy,
  pending,
  onApply,
}: {
  preset: ViralPresetListItem;
  disabled: boolean;
  busy: boolean;
  pending: boolean;
  onApply: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // Only play previews that are on screen — a full grid of looping clips
  // would otherwise decode dozens of videos at once.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) el.play().catch(() => {});
        else el.pause();
      },
      { threshold: 0.4 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [p.previewUrl]);

  const handleClick = () => {
    if (!disabled && !pending) onApply();
  };

  return (
    <Card
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || pending}
      aria-busy={busy}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleClick();
        }
      }}
      className={
        'group relative overflow-hidden p-0 gap-0 transition-colors ' +
        (disabled
          ? 'opacity-50 cursor-not-allowed'
          : 'cursor-pointer hover:border-orange-500/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500/60')
      }
    >
      <div className="relative aspect-video bg-gradient-to-br from-orange-500/15 via-muted to-violet-500/15">
        {p.previewUrl ? (
          <video
            ref={videoRef}
            src={p.previewUrl}
            muted
            loop
            playsInline
            preload="metadata"
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
              {p.cameraLabel}
            </span>
          </div>
        )}
        <Badge
          variant="outline"
          className={`absolute left-1.5 top-1.5 text-[9px] px-1.5 py-0 h-4 capitalize backdrop-blur-sm ${
            CATEGORY_TINT[p.category] || ''
          }`}
        >
          {p.category}
        </Badge>
        {busy && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/60">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        )}
        {!busy && !disabled && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/40 opacity-0 transition-opacity group-hover:opacity-100">
            <span className="flex items-center gap-1 rounded-full bg-orange-500 px-2.5 py-1 text-[10px] font-medium text-white">
              <Wand2 className="h-3 w-3" /> Use
            </span>
          </div>
        )}
      </div>
      <div className="p-2">
        <p className="text-xs font-semibold leading-tight">{p.label}</p>
        <p className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-muted-foreground">
          {p.tagline}
        </p>
      </div>
    </Card>
  );
}
