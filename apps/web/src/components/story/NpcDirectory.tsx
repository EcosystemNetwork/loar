/** Published characters from all universes to talk to, with the viewer's own first. */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Loader2, UserRound } from 'lucide-react';
import { SmartImage } from '@/components/SmartImage';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { trpcClient } from '@/utils/trpc';

type Characters = Awaited<ReturnType<typeof trpcClient.showrunner.characters.query>>;
type Character = Characters['explore'][number];

const PAGE = 24;

function CharacterCard({ character, mine }: { character: Character; mine: boolean }) {
  const { id, name, imageUrl, about, universeId, universeName } = character;
  return (
    <li className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
      <div className="relative flex aspect-square items-center justify-center bg-muted">
        <UserRound className="h-10 w-10 text-foreground/20" aria-hidden="true" />
        {imageUrl && (
          <SmartImage
            src={imageUrl}
            alt=""
            className="absolute inset-0 h-full w-full [&_img]:object-top"
          />
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <h3 className="truncate font-medium">{name}</h3>
        <p className="truncate text-xs text-muted-foreground">{universeName}</p>
        <p className="line-clamp-2 text-sm text-muted-foreground">{about}</p>
        <div className="mt-auto flex gap-2 pt-2">
          <Button asChild size="sm" className="flex-1">
            <Link
              to="/story/$universeId"
              params={{ universeId }}
              search={{ character: id }}
              aria-label={`Talk to ${name}`}
            >
              Talk
            </Link>
          </Button>
          {mine && (
            <Button asChild size="sm" variant="outline" className="flex-1">
              <Link
                to="/story/$universeId"
                params={{ universeId }}
                search={{ character: id, tab: 'npcs' }}
                aria-label={`Set up ${name}`}
              >
                Set up
              </Link>
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

function Section({
  title,
  characters,
  empty,
  mine = false,
}: {
  title: string;
  characters: Character[];
  empty: React.ReactNode;
  /** The viewer's own, so each gets a way to set it up. */
  mine?: boolean;
}) {
  const [shown, setShown] = useState(PAGE);
  return (
    <section aria-label={title} className="mb-10">
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {characters.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
          {characters.slice(0, shown).map((c) => (
            <CharacterCard key={c.id} character={c} mine={mine} />
          ))}
        </ul>
      )}
      {characters.length > shown && (
        <Button variant="outline" className="mt-4" onClick={() => setShown((n) => n + PAGE)}>
          Show more
        </Button>
      )}
    </section>
  );
}

export function NpcDirectory() {
  const [search, setSearch] = useState('');
  const { data, error } = useQuery({
    queryKey: ['npc-directory'],
    queryFn: () => trpcClient.showrunner.characters.query(),
  });

  if (error) return <p className="py-16 text-center text-sm text-destructive">{error.message}</p>;
  if (!data) {
    return <Loader2 className="mx-auto my-16 h-5 w-5 animate-spin" aria-label="Loading" />;
  }

  const wanted = search.trim().toLowerCase();
  const matching = <T extends Character>(characters: T[]) =>
    characters.filter((c) => `${c.name}\n${c.universeName}`.toLowerCase().includes(wanted));
  const noMatch = 'No characters match your search.';

  return (
    <>
      <Input
        type="search"
        aria-label="Search characters"
        placeholder="Search by character or universe"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="mb-8 max-w-sm"
      />
      <Section
        title="Your characters"
        mine
        characters={matching(data.mine)}
        empty={
          data.mine.length > 0 ? (
            noMatch
          ) : (
            <>
              None published yet.{' '}
              <Link to="/npcs" search={{ tab: 'create' }} className="text-violet-500 underline">
                Create an NPC
              </Link>
              , or turn on a character you already have: open{' '}
              <Link to="/studio" className="text-violet-500 underline">
                one of your universes
              </Link>
              , choose “Talk to characters & branch”, then NPC settings.
            </>
          )
        }
      />
      <Section
        title="Explore"
        characters={matching(data.explore)}
        empty={data.explore.length > 0 ? noMatch : 'No characters to explore yet.'}
      />
    </>
  );
}
