/**
 * Character Studio shell, shared by the 2D (/studio/characters/2d) and 3D
 * (/studio/characters/3d) studios: universe picker, 2D/3D switch and character
 * list. The selected universe and character live in the URL, so links, reloads
 * and switching studio keep them. New characters start as wiki entries
 * (/create/person).
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Box, Palette, PersonStanding, Plus, Search } from 'lucide-react';
import { trpcClient } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';
import { useIsUniverseAdmin } from '@/hooks/useIsUniverseAdmin';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { SmartImage } from '@/components/SmartImage';
import { cn } from '@/lib/utils';
import { CharacterWorkspace2D } from '@/components/characters/CharacterWorkspace2D';
import { CharacterWorkspace3D } from '@/components/characters/CharacterWorkspace3D';
import { PUPPET_KINDS } from '@/components/characters/clips';
import type {
  CharacterEntity,
  CharacterStudioMode,
  CharacterStudioSearch,
} from '@/components/characters/studio';
import { useWorldOverview, type WorldOverviewRow } from '@/components/world/useTripoJob';

const MODES = {
  '2d': {
    path: '/studio/characters/2d',
    tab: '2D Studio',
    icon: Palette,
    heading: 'Design your characters',
    intro:
      "Generate or upload a character's art, then make turnarounds, expressions, poses and outfits that keep the same look. Everything is saved to the character's wiki page.",
  },
  '3d': {
    path: '/studio/characters/3d',
    tab: '3D Studio',
    icon: Box,
    heading: 'Bring your characters to life',
    intro:
      "Turn a character's art into a 3D model, rig it with a skeleton, and give it animations. Everything you make shows up on the character's wiki page.",
  },
} as const;

interface UniverseOption {
  id: string;
  name?: string | null;
}

/** Page shell: universe picker, plus the sign-in and no-universe states. */
export function CharacterStudio({
  mode,
  search,
}: {
  mode: CharacterStudioMode;
  search: CharacterStudioSearch;
}) {
  const { universe, entity } = search;
  const navigate = useNavigate();
  const { path, heading, intro } = MODES[mode];
  const { address, isAuthenticated } = useWalletAuth();

  const { data: mine, isLoading: loadingMine } = useQuery({
    queryKey: ['studio', 'characters', 'my-universes', address],
    queryFn: async () => {
      // Prefer every universe the user can edit; fall back to ones they created.
      try {
        return await trpcClient.universes.getEditableByMe.query();
      } catch {
        return await trpcClient.universes.getByCreator.query({ creator: address! });
      }
    },
    enabled: !!address && isAuthenticated,
  });
  const universes = useMemo(
    () => (((mine as any)?.data ?? mine ?? []) as UniverseOption[]).filter((u) => u?.id),
    [mine]
  );
  const universeId = universe ?? universes[0]?.id;

  // Switching universe clears the selected character.
  const setUniverse = (id: string) =>
    void navigate({ to: path, search: { universe: id }, replace: true });
  const setEntity = (id: string) =>
    void navigate({ to: path, search: { universe: universeId, entity: id }, replace: true });

  return (
    <div className="container mx-auto max-w-7xl space-y-6 px-4 py-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-medium text-primary">
            <PersonStanding className="h-4 w-4" />
            Character Studio
          </div>
          <h1 className="text-2xl font-bold tracking-tight">{heading}</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">{intro}</p>
        </div>
        {universes.length > 0 && (
          <Select value={universeId} onValueChange={setUniverse}>
            <SelectTrigger className="w-[260px]" aria-label="Universe">
              <SelectValue placeholder="Pick a universe" />
            </SelectTrigger>
            <SelectContent>
              {universes.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.name || `${u.id.slice(0, 10)}…`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </header>

      <nav aria-label="Character studios" className="inline-flex rounded-lg bg-muted p-1">
        {(['2d', '3d'] as const).map((m) => {
          const { icon: Icon, tab, path: to } = MODES[m];
          return (
            <Link
              key={m}
              to={to}
              search={{ universe: universeId, entity }}
              aria-current={m === mode ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2 rounded-md px-4 py-1.5 text-sm font-medium transition-colors',
                m === mode
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Icon className="h-4 w-4" />
              {tab}
            </Link>
          );
        })}
      </nav>

      {!isAuthenticated && !universe ? (
        <EmptyState
          title="Sign in to open your characters"
          body="The studio works on the characters in universes you own or manage."
          action={
            <Button asChild>
              <Link to="/login" search={{ redirect: path } as never}>
                Sign in
              </Link>
            </Button>
          }
        />
      ) : loadingMine && !universeId ? (
        <Skeleton className="h-[480px] w-full" />
      ) : !universeId ? (
        <EmptyState
          title="No universes yet"
          body="Characters live in a universe's wiki. Create a universe, add a character, then come back to build it here."
          action={
            <Button asChild>
              <Link to="/cinematicUniverseCreate">Create a universe</Link>
            </Button>
          }
        />
      ) : (
        <StudioBody
          key={universeId}
          mode={mode}
          universeId={universeId}
          selectedId={entity}
          onSelect={setEntity}
        />
      )}
    </div>
  );
}

/** Searchable character list on the left, workspace for the selected one on the right. */
function StudioBody({
  mode,
  universeId,
  selectedId,
  onSelect,
}: {
  mode: CharacterStudioMode;
  universeId: string;
  selectedId: string | undefined;
  onSelect: (id: string) => void;
}) {
  const { data: rows = [], isLoading } = useWorldOverview(universeId);
  const { isAdmin } = useIsUniverseAdmin(universeId);
  const [query, setQuery] = useState('');

  const all = useMemo(
    () =>
      rows
        .filter((r) => PUPPET_KINDS.includes(r.kind))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [rows]
  );
  const characters = query
    ? all.filter((r) => r.name.toLowerCase().includes(query.toLowerCase()))
    : all;
  // From the full list, so searching never swaps the open character.
  const selected = all.find((c) => c.id === selectedId) ?? all[0] ?? null;

  return (
    <div className="grid gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <aside className="space-y-3">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search characters"
              className="pl-8"
              aria-label="Search characters"
            />
          </div>
          {isAdmin && (
            <Button asChild size="icon" variant="outline" aria-label="New character">
              <Link
                to="/create/$kind"
                params={{ kind: 'person' }}
                search={{ universe: universeId }}
              >
                <Plus className="h-4 w-4" />
              </Link>
            </Button>
          )}
        </div>

        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : characters.length === 0 ? (
          <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
            {query ? (
              'No characters match.'
            ) : (
              <>
                This wiki has no characters yet.{' '}
                {isAdmin && (
                  <Link
                    to="/create/$kind"
                    params={{ kind: 'person' }}
                    search={{ universe: universeId }}
                    className="font-medium text-primary underline-offset-2 hover:underline"
                  >
                    Add one
                  </Link>
                )}
              </>
            )}
          </div>
        ) : (
          <ul className="max-h-[70vh] space-y-1 overflow-y-auto pr-1" aria-label="Characters">
            {characters.map((c) => (
              <li key={c.id}>
                <RosterRow
                  row={c}
                  preferArt={mode === '2d'}
                  active={c.id === selected?.id}
                  onClick={() => onSelect(c.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main className="min-w-0">
        {selected ? (
          <Workspace key={selected.id} mode={mode} entityId={selected.id} isAdmin={isAdmin} />
        ) : (
          !isLoading && (
            <EmptyState
              title="Pick a character"
              body="Choose a character from the list to start working on it."
            />
          )
        )}
      </main>
    </div>
  );
}

/** One character in the list, showing how far along it is (art, 3D, animated). */
function RosterRow({
  row,
  preferArt,
  active,
  onClick,
}: {
  row: WorldOverviewRow;
  /** Show the 2D art rather than the 3D render. */
  preferArt: boolean;
  active: boolean;
  onClick: () => void;
}) {
  const picture = preferArt
    ? (row.imageUrl ?? row.thumbnailUrl)
    : (row.thumbnailUrl ?? row.imageUrl);
  const clips = row.puppet?.animations.length ?? 0;
  const stage = row.puppet ? 'Animated' : row.modelUrl ? '3D' : row.imageUrl ? 'Art' : 'No art';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg border p-2 text-left transition-colors',
        active ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-muted/50'
      )}
    >
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md bg-muted">
        {picture && <SmartImage src={picture} alt="" className="h-full w-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{row.name}</div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="capitalize">{row.kind}</span>
          <span aria-hidden>·</span>
          <span>{stage}</span>
          {clips > 0 && (
            <>
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                {clips} clip{clips === 1 ? '' : 's'}
              </span>
            </>
          )}
        </div>
      </div>
    </button>
  );
}

/** Loads the full entity and works out whether the user may build it. */
function Workspace({
  mode,
  entityId,
  isAdmin,
}: {
  mode: CharacterStudioMode;
  entityId: string;
  isAdmin: boolean;
}) {
  const { address } = useWalletAuth();
  const {
    data: entity,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['entity', entityId],
    queryFn: () => trpcClient.entities.get.query({ entityId }),
  });

  if (error) {
    return <EmptyState title="Could not open this character" body={error.message} />;
  }
  if (isLoading || !entity) return <Skeleton className="h-[520px] w-full" />;
  const e = entity as unknown as CharacterEntity;
  const canManage = isAdmin || (!!address && e.creator?.toLowerCase() === address.toLowerCase());
  return mode === '2d' ? (
    <CharacterWorkspace2D entity={e} canManage={canManage} />
  ) : (
    <CharacterWorkspace3D entity={e} canManage={canManage} />
  );
}

/** Centered message with an optional call to action. */
function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-16 text-center">
      <PersonStanding className="h-8 w-8 text-muted-foreground" />
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="max-w-md text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  );
}
