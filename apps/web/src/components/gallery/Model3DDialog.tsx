/**
 * Viewer dialog for one gallery 3D model: the model, its rigged and animated
 * versions, and where it came from. Used by the wiki (view only) and My Works
 * (where the creator can also rig and animate it).
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { safeHttpUrl } from '@/lib/safe-url';
import { resolveIpfsUrl, resolveIpfsUrlPreferred } from '@/utils/ipfs-url';
import { useResolvedIpfsUrl } from '@/hooks/useResolvedIpfsUrl';
import { ModelViewer } from '@/components/ModelViewerLazy';
import { Badge } from '@/components/ui/badge';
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

/**
 * Rig types exposed in the 3D testbench. Mirror the server enum
 * (apps/server/src/routers/generation/threed.routes.ts). Tripo3D rigs every
 * type, humanoids and monsters included; `biped` falls back to Meshy auto-rig
 * only when the user has no Tripo key. `auto` (picker only — never a tag on
 * a rigged item) lets Tripo's rig-check pick the skeleton.
 */
type RigTypeId =
  | 'biped'
  | 'quadruped'
  | 'hexapod'
  | 'octopod'
  | 'avian'
  | 'serpentine'
  | 'aquatic'
  | 'others';

const RIG_TYPES: RigTypeId[] = [
  'biped',
  'quadruped',
  'hexapod',
  'octopod',
  'avian',
  'serpentine',
  'aquatic',
  'others',
];

const RIG_TYPE_LABELS: Record<RigTypeId, string> = {
  biped: 'Humanoid',
  quadruped: 'Quadruped',
  hexapod: 'Insect (6 legs)',
  octopod: 'Spider (8 legs)',
  avian: 'Bird',
  serpentine: 'Snake / serpent',
  aquatic: 'Fish / aquatic',
  others: 'Vehicle / other',
};

type RigChoice = RigTypeId | 'auto';
const RIG_CHOICES: RigChoice[] = ['auto', ...RIG_TYPES];

const RIG_CHOICE_LABELS: Record<RigChoice, string> = {
  auto: 'Auto-detect',
  ...RIG_TYPE_LABELS,
};

const RIG_TYPE_HINTS: Record<RigChoice, string> = {
  auto: 'Tripo3D inspects the mesh and picks the skeleton — humanoid, monster, beast, bug, bird…',
  biped: 'People, orcs, demons, two-legged monsters — Tripo3D (Meshy if you only have a Meshy key)',
  quadruped: 'Dogs, horses, lions, dinosaurs — uses Tripo3D',
  hexapod: 'Insects, beetles, ants — uses Tripo3D',
  octopod: 'Spiders, crabs — uses Tripo3D',
  avian: 'Birds, dragons with wings — uses Tripo3D',
  serpentine: 'Snakes, eels, serpents — uses Tripo3D',
  aquatic: 'Fish, sharks, sea creatures — uses Tripo3D',
  others: 'Planes, cars, boats, mechs — uses Tripo3D generic',
};

/**
 * Modal preview for a single 3D model. Wraps the testbench-mode ModelViewer
 * and pulls lineage (source 2D image, turntable video, rigged + animated
 * derivatives). Read-only by default; with `canAnimate` the model's creator
 * can also rig it and add animation presets.
 */
export function Model3DDialog({
  item,
  onOpenChange,
  canAnimate = false,
}: {
  item: any | null;
  onOpenChange: (open: boolean) => void;
  /** Offer rigging and animation. Set only where the model is the user's own; the server checks too. */
  canAnimate?: boolean;
}) {
  const queryClient = useQueryClient();
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [pendingRig, setPendingRig] = useState(false);
  const [pendingActionRef, setPendingActionRef] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [chosenRigType, setChosenRigType] = useState<RigChoice>('auto');

  const { data: lineage } = useQuery({
    queryKey: ['gallery', 'lineage', item?.id],
    queryFn: () => trpcClient.gallery.lineage.query({ contentId: item!.id }),
    enabled: !!item?.id,
    // Poll while an action is in flight so the new derivative shows up
    // automatically when the provider finishes (1–5 min typical for rigging,
    // 30s–3min for an animation retarget).
    refetchInterval: pendingRig || pendingActionRef !== null ? 5000 : false,
    staleTime: pendingRig || pendingActionRef !== null ? 0 : 5 * 60 * 1000,
  });

  const derivatives = (lineage?.derivatives ?? []) as any[];
  const riggedItem = derivatives.find(
    (d) => typeof d.generationId === 'string' && d.generationId.startsWith('rig:')
  );
  const animatedItems = derivatives.filter(
    (d) => typeof d.generationId === 'string' && d.generationId.startsWith('anim:')
  );
  const turntable = derivatives.find(
    (d) => d.mediaType === 'video' && Array.isArray(d.tags) && d.tags.includes('turntable')
  );

  // Pull rig provider + rig type out of the rigged derivative so we filter the
  // preset grid correctly (Meshy biped vs Tripo quadruped etc.).
  const riggedProvider: 'meshy' | 'tripo' | null = riggedItem?.generationId?.startsWith(
    'rig:meshy:'
  )
    ? 'meshy'
    : riggedItem?.generationId?.startsWith('rig:tripo:')
      ? 'tripo'
      : null;
  const riggedRigType: RigTypeId | null = riggedItem
    ? (RIG_TYPES.find((t) => riggedItem.tags?.includes(t)) ?? null)
    : null;

  const { data: presets } = useQuery({
    queryKey: ['threed', 'animationPresets'],
    queryFn: () => trpcClient.threed.animationPresets.query(),
    staleTime: Infinity,
  });

  // Presets filtered to those compatible with the *existing* rigged item's
  // provider + rig type. If no rigged item yet, this is empty.
  const visiblePresets = (presets ?? []).filter(
    (p) =>
      riggedProvider === p.provider && (riggedRigType ? p.rigTypes.includes(riggedRigType) : true)
  );

  // Clear pending flags as soon as the expected derivative appears.
  useEffect(() => {
    if (pendingRig && riggedItem) setPendingRig(false);
  }, [pendingRig, riggedItem]);
  useEffect(() => {
    if (pendingActionRef === null) return;
    const arrived = animatedItems.some(
      (d) =>
        typeof d.generationModel === 'string' &&
        (d.generationModel === `meshy-animation:${pendingActionRef}` ||
          d.generationModel === `tripo-animation:${pendingActionRef}`)
    );
    if (arrived) setPendingActionRef(null);
  }, [pendingActionRef, animatedItems]);

  // Reset transient state when switching items.
  useEffect(() => {
    setViewerUrl(null);
    setPendingRig(false);
    setPendingActionRef(null);
    setActionError(null);
    setChosenRigType('auto');
  }, [item?.id]);

  const sourceImageUrl = item?.sourceImageUrl
    ? resolveIpfsUrl(item.sourceImageUrl)
    : lineage?.parent?.mediaUrl
      ? resolveIpfsUrl(lineage.parent.mediaUrl)
      : null;

  const rigMutation = useMutation({
    mutationFn: ({ contentId, rigType }: { contentId: string; rigType: RigChoice }) =>
      trpcClient.threed.rig.mutate({ contentId, rigType }),
    onMutate: () => {
      setActionError(null);
      setPendingRig(true);
    },
    onError: (err: any) => {
      setPendingRig(false);
      setActionError(err?.message ?? 'Rigging failed to start');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gallery', 'lineage', item?.id] });
    },
  });

  const animateMutation = useMutation({
    mutationFn: ({ riggedContentId, actionRef }: { riggedContentId: string; actionRef: string }) =>
      trpcClient.threed.animate.mutate({ riggedContentId, actionRef }),
    onMutate: (vars) => {
      setActionError(null);
      setPendingActionRef(vars.actionRef);
    },
    onError: (err: any) => {
      setPendingActionRef(null);
      setActionError(err?.message ?? 'Animation failed to start');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gallery', 'lineage', item?.id] });
    },
  });

  const activeUrl = viewerUrl ?? (item?.mediaUrl ? resolveIpfsUrl(item.mediaUrl) : null);
  const itemPosterUrl = useResolvedIpfsUrl(item?.thumbnailUrl);
  const turntablePosterUrl = useResolvedIpfsUrl(turntable?.thumbnailUrl);

  return (
    <Dialog open={!!item} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl">
        <DialogHeader>
          <DialogTitle>{item?.title ?? '3D Model'}</DialogTitle>
          {item?.description && <DialogDescription>{item.description}</DialogDescription>}
        </DialogHeader>
        {item?.mediaUrl && activeUrl ? (
          <div className="grid gap-4 md:grid-cols-[1fr_260px]">
            <div className="flex flex-col gap-2">
              <div className="h-[60vh] w-full">
                <ModelViewer
                  src={activeUrl}
                  poster={itemPosterUrl}
                  alt={item.title || '3D Model'}
                  className="h-full"
                  testbench
                />
              </div>
              {/* Variant switcher: static / rigged base / each animated take */}
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewerUrl(resolveIpfsUrl(item.mediaUrl))}
                  className={`px-2 py-1 rounded border ${
                    activeUrl === resolveIpfsUrl(item.mediaUrl)
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Static
                </button>
                {riggedItem && (
                  <button
                    type="button"
                    onClick={() => setViewerUrl(resolveIpfsUrl(riggedItem.mediaUrl))}
                    className={`px-2 py-1 rounded border ${
                      activeUrl === resolveIpfsUrl(riggedItem.mediaUrl)
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    Rigged
                  </button>
                )}
                {animatedItems.map((d) => {
                  const presetName =
                    (presets ?? []).find(
                      (p) =>
                        d.generationModel === `meshy-animation:${p.actionRef}` ||
                        d.generationModel === `tripo-animation:${p.actionRef}`
                    )?.name ??
                    d.tags?.find(
                      (t: string) =>
                        !['character', '3d', 'animated', ...RIG_TYPES].includes(t as RigTypeId)
                    ) ??
                    'Animation';
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setViewerUrl(resolveIpfsUrl(d.mediaUrl))}
                      className={`px-2 py-1 rounded border capitalize ${
                        activeUrl === resolveIpfsUrl(d.mediaUrl)
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {presetName}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-4 overflow-y-auto max-h-[65vh] pr-1">
              {/* Rigging + animation — only where canAnimate is set */}
              {canAnimate && (
                <div className="rounded-md border p-3 space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Animate</p>
                  {!riggedItem ? (
                    <>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Rig this mesh once (~1–5 min) to unlock the animation library. Tripo3D rigs
                        humanoids, monsters and creatures; Auto-detect picks the skeleton for you.
                      </p>
                      <div className="space-y-1.5">
                        <label className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Rig type
                        </label>
                        <Select
                          value={chosenRigType}
                          onValueChange={(v) => setChosenRigType(v as RigChoice)}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {RIG_CHOICES.map((t) => (
                              <SelectItem key={t} value={t} className="text-xs">
                                {RIG_CHOICE_LABELS[t]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[10px] text-muted-foreground italic">
                          {RIG_TYPE_HINTS[chosenRigType]}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        className="w-full"
                        disabled={pendingRig || rigMutation.isPending}
                        onClick={() =>
                          rigMutation.mutate({ contentId: item.id, rigType: chosenRigType })
                        }
                      >
                        {pendingRig || rigMutation.isPending
                          ? 'Rigging…'
                          : chosenRigType === 'auto'
                            ? 'Detect skeleton & rig'
                            : `Rig as ${RIG_TYPE_LABELS[chosenRigType].toLowerCase()}`}
                      </Button>
                    </>
                  ) : (
                    <>
                      <p className="text-[11px] text-muted-foreground">
                        Rigged as{' '}
                        <span className="font-medium">
                          {riggedRigType ? RIG_TYPE_LABELS[riggedRigType] : 'unknown'}
                        </span>{' '}
                        ({riggedProvider}). Pick a preset — each adds a new GLB to the switcher.
                      </p>
                      {visiblePresets.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground italic">
                          No presets available for this rig type yet.
                        </p>
                      ) : (
                        <div className="grid grid-cols-2 gap-1.5">
                          {visiblePresets.map((p) => {
                            const already = animatedItems.some(
                              (d) =>
                                d.generationModel === `meshy-animation:${p.actionRef}` ||
                                d.generationModel === `tripo-animation:${p.actionRef}`
                            );
                            const isPending = pendingActionRef === p.actionRef;
                            return (
                              <Button
                                key={p.actionRef}
                                size="sm"
                                variant={already ? 'secondary' : 'outline'}
                                className="text-xs h-8"
                                disabled={already || isPending || animateMutation.isPending}
                                onClick={() =>
                                  animateMutation.mutate({
                                    riggedContentId: riggedItem.id,
                                    actionRef: p.actionRef,
                                  })
                                }
                                title={p.category}
                              >
                                {isPending ? '…' : already ? `✓ ${p.name}` : p.name}
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                  {actionError && (
                    <p className="text-[11px] text-red-500 leading-snug">{actionError}</p>
                  )}
                </div>
              )}

              {sourceImageUrl && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1.5">Source concept</p>
                  <div className="aspect-square rounded-md overflow-hidden bg-muted">
                    <img
                      src={sourceImageUrl}
                      alt="Source concept"
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
              )}
              {turntable?.mediaUrl && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1.5">
                    Turntable preview
                  </p>
                  <div className="aspect-square rounded-md overflow-hidden bg-black">
                    <video
                      src={resolveIpfsUrlPreferred(turntable.mediaUrl)}
                      poster={turntablePosterUrl}
                      className="w-full h-full object-cover"
                      controls
                      muted
                      loop
                      playsInline
                    />
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Assets</p>
                <a
                  href={safeHttpUrl(activeUrl)}
                  target="_blank"
                  rel="noreferrer"
                  download
                  className="block"
                >
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    Download active GLB
                  </Button>
                </a>
                {item.generationModel && (
                  <p className="text-[11px] text-muted-foreground pt-1">
                    Generated by {item.generationModel}
                  </p>
                )}
                {Array.isArray(item.tags) && item.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {item.tags.map((tag: string) => (
                      <Badge key={tag} variant="secondary" className="text-[10px]">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="h-[40vh] flex items-center justify-center text-muted-foreground text-sm">
            No 3D asset URL available for this item.
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
