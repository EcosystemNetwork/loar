/**
 * /story/:universeId: talk to a universe's characters, or branch its story. Its
 * team also sets up characters as NPCs here.
 * Shown only while the admin's AI showrunner switch is on, behind the same
 * token gate as the player.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { TokenGateGuard } from '@/components/governance/TokenGateGuard';
import { BranchStory } from '@/components/story/BranchStory';
import { CharacterChat } from '@/components/story/CharacterChat';
import { NpcSettings } from '@/components/story/NpcSettings';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';

export const Route = createFileRoute('/story/$universeId')({
  validateSearch: (search: Record<string, unknown>): { character?: string; tab?: 'npcs' } => ({
    ...(typeof search.character === 'string' ? { character: search.character } : {}),
    ...(search.tab === 'npcs' ? { tab: 'npcs' as const } : {}),
  }),
  component: StoryPage,
});

function StoryPage() {
  const { universeId } = Route.useParams();
  return (
    <main className="mx-auto min-h-screen max-w-5xl px-4 py-8">
      <TokenGateGuard universeId={universeId} target="play">
        <Story key={universeId} universeId={universeId} />
      </TokenGateGuard>
    </main>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="py-16 text-center text-sm text-muted-foreground">{children}</p>
);

function Story({ universeId }: { universeId: string }) {
  const { character, tab } = Route.useSearch();
  const { showrunnerEnabled, isLoading: flagsLoading } = useFeatureFlags();
  const { isAuthenticated } = useWalletAuth();
  const { data: cast, error } = useQuery({
    queryKey: ['showrunner-cast', universeId],
    queryFn: () => trpcClient.showrunner.cast.query({ universeId }),
    enabled: showrunnerEnabled && isAuthenticated,
  });

  if (!flagsLoading && !showrunnerEnabled) return <Note>This isn't available right now.</Note>;
  if (!flagsLoading && !isAuthenticated) {
    return (
      <Note>
        <Link to="/login" className="text-violet-500 underline">
          Sign in
        </Link>{' '}
        to talk to characters and branch the story.
      </Note>
    );
  }
  if (error) return <Note>{error.message}</Note>;
  if (!cast) {
    return (
      <Note>
        <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-label="Loading" />
      </Note>
    );
  }
  return (
    <>
      <h1 className="mb-1 text-2xl font-bold">{cast.universeName}</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        Written by AI from this universe's canon. It can get things wrong.
      </p>
      {/* All stay mounted, so switching tabs keeps conversations, unsaved settings and the open branch. */}
      <Tabs defaultValue={tab === 'npcs' && cast.canEditNpcs ? 'npcs' : 'talk'}>
        <TabsList className="mb-4">
          <TabsTrigger value="talk">Talk to characters</TabsTrigger>
          <TabsTrigger value="branch">Branch the story</TabsTrigger>
          {cast.canEditNpcs && <TabsTrigger value="npcs">NPC settings</TabsTrigger>}
        </TabsList>
        <TabsContent value="talk" forceMount className="data-[state=inactive]:hidden">
          <CharacterChat universeId={universeId} cast={cast} initialCharacterId={character} />
        </TabsContent>
        <TabsContent value="branch" forceMount className="data-[state=inactive]:hidden">
          <BranchStory universeId={universeId} storyPoints={cast.storyPoints} />
        </TabsContent>
        {cast.canEditNpcs && (
          <TabsContent value="npcs" forceMount className="data-[state=inactive]:hidden">
            <NpcSettings universeId={universeId} cast={cast} initialCharacterId={character} />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}
