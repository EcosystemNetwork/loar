/**
 * 3D Character Studio workspace (/studio/characters/3d): cover art → 3D model
 * → rig → motion library for one wiki character. Every output is written back
 * to the character's wiki page. The art itself is made in the 2D studio.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bone, Box, Footprints, ImageIcon, Palette, PersonStanding, Sparkles } from 'lucide-react';
import { trpcClient } from '@/utils/trpc';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SmartImage } from '@/components/SmartImage';
import { cn } from '@/lib/utils';
import { AnimationPicker } from '@/components/characters/AnimationPicker';
import { CharacterViewer } from '@/components/characters/CharacterViewer';
import { WorkspaceHeader } from '@/components/characters/WorkspaceHeader';
import type { CharacterWorkspaceProps } from '@/components/characters/studio';
import { RIG_TYPES, type Puppet, type RigType } from '@/components/characters/clips';
import { JobList } from '@/components/world/Entity3DStudio';
import { useEntityTripoJobs } from '@/components/world/useTripoJob';

/**
 * Viewer and the four build steps for one character. Every build runs as a
 * background Tripo job; results are saved to the entity's metadata by the server.
 */
export function CharacterWorkspace3D({ entity, canManage }: CharacterWorkspaceProps) {
  const meta = (entity.metadata ?? {}) as Record<string, any>;
  const puppet = (meta.puppet ?? null) as Puppet | null;
  // Newest source first: full build, then model-only, then an older plain URL.
  const modelUrl: string | null =
    puppet?.modelUrl ?? meta.model3d?.glbUrl ?? (meta.modelUrl as string | undefined) ?? null;
  // Same model, but the lighter web version when there is one.
  const viewerModel: string | null = puppet?.modelUrl
    ? (puppet.webModelUrl ?? puppet.modelUrl)
    : meta.model3d?.glbUrl
      ? (meta.model3d.webGlbUrl ?? meta.model3d.glbUrl)
      : modelUrl;
  const posterUrl: string | null = puppet?.thumbnailUrl ?? meta.model3d?.thumbnailUrl ?? null;
  const rigged = !!puppet?.riggedModelUrl && !!puppet.rigType;
  const clips = puppet?.animations ?? [];
  const noArt = !entity.imageUrl;

  const jobsQuery = useEntityTripoJobs(entity.id, canManage);
  const jobs = jobsQuery.data ?? [];
  const running = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
  // True while a job of any of these kinds is queued or running.
  const busy = (...kinds: string[]) => running.some((j) => kinds.includes(j.kind));

  // puppetRig: skeleton for a full build. rigType: for rigging the current model.
  const [puppetRig, setPuppetRig] = useState<RigType>(
    entity.kind === 'person' ? 'biped' : 'quadruped'
  );
  const [rigType, setRigType] = useState<RigType | 'auto'>('auto');

  const started = (label: string) => {
    toast.success(`${label} started`, { description: 'Runs in the background — usually 1–5 min.' });
    void jobsQuery.refetch();
  };
  const onError = (err: unknown) => {
    // byokRequired errors open the global "add your key" modal (query-client.ts).
    const e = err as { data?: { byokRequired?: boolean }; message?: string };
    if (!e?.data?.byokRequired) toast.error(e?.message ?? 'Something went wrong');
  };

  // The four builds: model only, full character, rig only, and add animations.
  const generate = useMutation({
    mutationFn: (quality: 'hifi' | 'game') =>
      trpcClient.tripo.entityTo3D.mutate({ entityId: entity.id, quality }),
    onSuccess: () => started('3D model'),
    onError,
  });
  const buildPuppet = useMutation({
    mutationFn: () =>
      trpcClient.tripo.characterPuppet.mutate({ entityId: entity.id, rigType: puppetRig }),
    onSuccess: () => started('Full character build'),
    onError,
  });
  const rig = useMutation({
    mutationFn: () => trpcClient.tripo.rigEntityModel.mutate({ entityId: entity.id, rigType }),
    onSuccess: () => started('Rig'),
    onError,
  });
  const animate = useMutation({
    mutationFn: (animations: string[]) =>
      trpcClient.tripo.animateCharacter.mutate({
        entityId: entity.id,
        animations: animations as Parameters<
          typeof trpcClient.tripo.animateCharacter.mutate
        >[0]['animations'],
      }),
    onSuccess: (_d, presets) =>
      started(`${presets.length} animation${presets.length === 1 ? '' : 's'}`),
    onError,
  });

  return (
    <div className="space-y-6">
      <WorkspaceHeader
        entity={entity}
        detail={puppet?.rigType ? `${puppet.rigType} rig` : undefined}
        building={running.length}
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="overflow-hidden">
          <CardContent className="p-4">
            {viewerModel ? (
              <CharacterViewer
                name={entity.name}
                modelUrl={viewerModel}
                posterUrl={posterUrl}
                usdzUrl={(meta.usdzUrl as string | undefined) ?? null}
                clips={clips}
                className="max-h-[560px]"
              />
            ) : (
              <div className="flex aspect-square max-h-[560px] w-full flex-col items-center justify-center gap-3 rounded-md bg-muted/30 text-center">
                {entity.imageUrl ? (
                  <SmartImage
                    src={entity.imageUrl}
                    alt={entity.name}
                    className="max-h-[70%] max-w-[70%] rounded-md object-contain"
                  />
                ) : (
                  <ImageIcon className="h-10 w-10 text-muted-foreground" />
                )}
                <p className="px-6 text-sm text-muted-foreground">
                  {noArt
                    ? 'No cover art yet — 3D is generated from it.'
                    : 'No 3D model yet. Generate one from this art.'}
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-3">
          <Step
            n={1}
            icon={<ImageIcon className="h-4 w-4" />}
            title="Cover art"
            done={!noArt}
            hint={
              noArt
                ? '3D is built from this. Generate or upload a full-body picture in the 2D studio.'
                : 'Full-body, plain-background art rigs best.'
            }
          >
            {canManage && (
              <Button asChild size="sm" variant={noArt ? 'default' : 'outline'}>
                <Link
                  to="/studio/characters/2d"
                  search={{ universe: entity.universeAddress ?? undefined, entity: entity.id }}
                >
                  <Palette className="mr-1 h-3.5 w-3.5" />
                  {noArt ? 'Make art in the 2D studio' : 'Change art in the 2D studio'}
                </Link>
              </Button>
            )}
          </Step>

          <Step
            n={2}
            icon={<Box className="h-4 w-4" />}
            title="3D model"
            done={!!modelUrl}
            hint="The full build poses the art, makes a turnaround sheet, then a body, rig and starter clips. The turnaround also keeps this character on-model in videos."
          >
            {canManage && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={puppetRig} onValueChange={(v) => setPuppetRig(v as RigType)}>
                    <SelectTrigger className="h-8 w-[160px] text-xs" aria-label="Skeleton type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RIG_TYPES.map((r) => (
                        <SelectItem key={r.id} value={r.id} className="text-xs">
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    size="sm"
                    disabled={noArt || busy('character_puppet') || buildPuppet.isPending}
                    onClick={() => buildPuppet.mutate()}
                  >
                    <Footprints className="mr-1 h-3.5 w-3.5" />
                    {puppet?.riggedModelUrl ? 'Rebuild character' : 'Full build'}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">Model only:</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={noArt || busy('entity_model') || generate.isPending}
                    onClick={() => generate.mutate('hifi')}
                  >
                    <Sparkles className="mr-1 h-3.5 w-3.5" />
                    High detail
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={noArt || busy('entity_model') || generate.isPending}
                    onClick={() => generate.mutate('game')}
                  >
                    Game-ready
                  </Button>
                </div>
              </>
            )}
          </Step>

          <Step
            n={3}
            icon={<Bone className="h-4 w-4" />}
            title="Rig"
            done={rigged}
            hint={
              modelUrl
                ? 'Adds a skeleton to the current model without rebuilding it. Auto-detect picks humanoid, quadruped, spider, snake and so on.'
                : 'Needs a 3D model first.'
            }
          >
            {canManage && modelUrl && (
              <div className="flex flex-wrap items-center gap-2">
                <Select value={rigType} onValueChange={(v) => setRigType(v as RigType | 'auto')}>
                  <SelectTrigger className="h-8 w-[160px] text-xs" aria-label="Rig type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto" className="text-xs">
                      Auto-detect
                    </SelectItem>
                    {RIG_TYPES.map((r) => (
                      <SelectItem key={r.id} value={r.id} className="text-xs">
                        {r.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  variant={rigged ? 'outline' : 'default'}
                  disabled={busy('rig_model', 'character_puppet') || rig.isPending}
                  onClick={() => rig.mutate()}
                >
                  {rigged ? 'Re-rig' : 'Rig model'}
                </Button>
              </div>
            )}
          </Step>

          <Step
            n={4}
            icon={<Footprints className="h-4 w-4" />}
            title="Animations"
            done={clips.length > 0}
            hint={
              rigged
                ? `${clips.length} in the motion library. Add up to 10 at a time; they merge into the library.`
                : 'Rig the character first; animations play on its skeleton.'
            }
          >
            {canManage && rigged && (
              <AnimationPicker
                rigType={puppet!.rigType as RigType}
                owned={clips.map((c) => c.preset)}
                busy={busy('animate_model', 'rig_model', 'character_puppet') || animate.isPending}
                onAdd={(presets) => animate.mutate(presets)}
              />
            )}
          </Step>

          {!canManage && (
            <p className="text-xs text-muted-foreground">
              Only this character&apos;s creator or a universe manager can build it.
            </p>
          )}
        </div>
      </div>

      {puppet?.turnaround && (
        <section className="space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <PersonStanding className="h-4 w-4" />
            Turnaround
            <span className="text-xs font-normal text-muted-foreground">
              (character references for image and video generation)
            </span>
          </h3>
          <div className="grid grid-cols-4 gap-2 sm:max-w-xl">
            {(['front', 'left', 'back', 'right'] as const).map((v) =>
              puppet.turnaround?.[v] ? (
                <figure key={v} className="space-y-1">
                  <SmartImage
                    src={puppet.turnaround[v]!}
                    alt={`${entity.name}, ${v} view`}
                    className="aspect-square w-full rounded-md border bg-muted/30 object-contain"
                  />
                  <figcaption className="text-center text-[11px] capitalize text-muted-foreground">
                    {v}
                  </figcaption>
                </figure>
              ) : null
            )}
          </div>
        </section>
      )}

      {canManage && jobs.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-medium">Recent jobs</h3>
          <JobList jobs={jobs} onRetried={() => void jobsQuery.refetch()} />
        </section>
      )}
    </div>
  );
}

/** A numbered build step; the number is highlighted once the step is done. */
function Step({
  n,
  icon,
  title,
  hint,
  done,
  children,
}: {
  n: number;
  icon: React.ReactNode;
  title: string;
  hint: string;
  done: boolean;
  children?: React.ReactNode;
}) {
  return (
    <section className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span
          className={cn(
            'flex h-5 w-5 items-center justify-center rounded-full text-[11px] tabular-nums',
            done ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
          )}
          aria-label={done ? `Step ${n}, done` : `Step ${n}`}
        >
          {n}
        </span>
        {icon}
        {title}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {children && <div className="space-y-2">{children}</div>}
    </section>
  );
}
