/**
 * Cast strip — the universe's characters, places, items and lore, docked on
 * the editor canvas.
 *
 * Drag a card onto the canvas or a scene, or press its + button. Character
 * cards show their 3D state (model / rigged) and open the Character Studio;
 * the rest open their wiki page.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bone, Box, ChevronDown, ChevronUp, PersonStanding, Plus } from 'lucide-react';
import { trpcClient } from '@/utils/trpc';
import { SmartImage } from '@/components/SmartImage';
import { setEntityDrag, toEntityDrag, type EntityDrag } from '@/lib/canvasItems';

interface CastEntity {
  id: string;
  name: string;
  description?: string;
  imageUrl?: string | null;
  metadata?: Record<string, any> | null;
}

/** 3D state from the same metadata keys Entity3DStudio reads. */
export function castStatus(e: CastEntity): 'rigged' | 'model' | 'art' {
  const md = e.metadata ?? {};
  const puppet = md.puppet as Record<string, any> | undefined;
  if (puppet?.riggedModelUrl && puppet?.rigType) return 'rigged';
  if (puppet?.modelUrl || md.model3d?.glbUrl || md.modelUrl) return 'model';
  return 'art';
}

/** Samples (the NFT base bodies) first, then everyone else, by name. */
export function sortCast<T extends CastEntity>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const sa = a.metadata?.sample ? 0 : 1;
    const sb = b.metadata?.sample ? 0 : 1;
    return sa - sb || a.name.localeCompare(b.name);
  });
}

const KINDS = [
  ['person', 'Cast'],
  ['place', 'Places'],
  ['thing', 'Items'],
  ['lore', 'Lore'],
] as const;

export function CastStrip({
  universeId,
  onAdd,
}: {
  universeId: string;
  onAdd: (entity: EntityDrag) => void;
}) {
  const [open, setOpen] = useState(true);
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>('person');
  const { data, isLoading } = useQuery({
    queryKey: ['entities', 'cast', universeId, kind],
    queryFn: () =>
      trpcClient.entities.list.query({ universeAddress: universeId, kind, limit: 200 }),
    enabled: !!universeId,
    staleTime: 30_000,
  });
  const cast = sortCast(((data?.entities ?? []) as CastEntity[]).filter(Boolean));

  return (
    <div className="pointer-events-auto max-w-[min(56rem,calc(100vw-2rem))] rounded-xl border border-border bg-card/85 shadow-lg backdrop-blur-sm">
      <div className="flex w-full items-center gap-1 px-3 py-1.5 text-sm">
        <PersonStanding className="h-4 w-4 text-primary" />
        {KINDS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={kind === id}
            onClick={() => {
              setKind(id);
              setOpen(true);
            }}
            className={`rounded px-2 py-0.5 font-medium ${
              kind === id
                ? 'bg-primary/15 text-primary'
                : 'text-foreground/70 hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
        <span className="text-xs text-muted-foreground tabular-nums">
          {isLoading ? '…' : cast.length}
        </span>
        <span className="ml-3 hidden text-xs text-muted-foreground md:inline">
          Drag onto the canvas or a scene
        </span>
        <Link
          to="/studio/characters"
          search={{ universe: universeId } as never}
          className="ml-auto pl-3 text-xs text-primary hover:underline"
        >
          Character Studio
        </Link>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={open ? 'Collapse' : 'Expand'}
          className="text-foreground/70 hover:text-foreground"
        >
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </button>
      </div>

      {open && (
        <ul className="flex gap-2 overflow-x-auto px-3 pb-3">
          {isLoading &&
            Array.from({ length: 6 }).map((_, i) => (
              <li key={i} className="h-36 w-24 shrink-0 animate-pulse rounded-lg bg-muted" />
            ))}
          {!isLoading && cast.length === 0 && (
            <li className="py-2 text-xs text-muted-foreground">
              Nothing here yet.{' '}
              <Link
                to="/create/$kind"
                params={{ kind }}
                search={{ universe: universeId } as never}
                className="text-primary hover:underline"
              >
                Create one
              </Link>
            </li>
          )}
          {cast.map((e) => {
            const status = castStatus(e);
            return (
              <li key={e.id} className="relative w-24 shrink-0">
                <button
                  type="button"
                  aria-label={`Add ${e.name} to the canvas`}
                  title="Add to the canvas"
                  onClick={() => onAdd(toEntityDrag({ ...e, kind }))}
                  className="absolute bottom-7 right-1 z-10 rounded-full bg-primary p-1 text-primary-foreground shadow hover:opacity-90"
                >
                  <Plus className="h-3 w-3" />
                </button>
                <Link
                  {...(kind === 'person'
                    ? {
                        to: '/studio/characters',
                        search: { universe: universeId, entity: e.id } as never,
                      }
                    : { to: '/wiki/entity/$id', params: { id: e.id } as never })}
                  onDragStart={(ev) => setEntityDrag(ev.dataTransfer, { ...e, kind })}
                  className="group block overflow-hidden rounded-lg border border-border bg-background/60 hover:border-primary/60"
                  title={`${e.name}. Click to open, or drag onto the canvas`}
                >
                  <div className="relative h-28 w-full bg-muted">
                    {e.imageUrl ? (
                      <SmartImage
                        src={e.imageUrl}
                        alt={e.name}
                        className="h-full w-full object-cover object-top"
                      />
                    ) : (
                      <PersonStanding className="absolute inset-0 m-auto h-8 w-8 text-muted-foreground" />
                    )}
                    {status !== 'art' && (
                      <span
                        className="absolute right-1 top-1 flex items-center gap-0.5 rounded bg-background/80 px-1 py-0.5 text-[10px] font-medium"
                        title={status === 'rigged' ? 'Rigged 3D character' : '3D model'}
                      >
                        {status === 'rigged' ? (
                          <Bone className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Box className="h-3 w-3 text-sky-400" />
                        )}
                        {status === 'rigged' ? 'Rig' : '3D'}
                      </span>
                    )}
                    {e.metadata?.sample && (
                      <span className="absolute left-1 top-1 rounded bg-violet-500/90 px-1 py-0.5 text-[10px] font-semibold text-background">
                        {String(e.metadata.bodyType ?? 'Sample')}
                      </span>
                    )}
                  </div>
                  <p className="truncate px-1.5 py-1 text-[11px] leading-tight text-foreground/90 group-hover:text-foreground">
                    {e.name}
                  </p>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
