/**
 * /npcs: published characters you can talk to. Yours come first, with a way to set
 * them up for games. A second tab creates a new one. Shown only to accounts the server lets use NPCs.
 */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { CreateNpc } from '@/components/story/CreateNpc';
import { NpcDirectory } from '@/components/story/NpcDirectory';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/npcs')({
  head: () => pageHead('NPCs', 'Talk to characters from LOAR universes and put yours in games.'),
  validateSearch: (search: Record<string, unknown>): { tab?: 'create' } =>
    search.tab === 'create' ? { tab: 'create' } : {},
  beforeLoad: ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/npcs' } });
    }
  },
  component: NpcsPage,
});

function NpcsPage() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { npcsEnabled, isLoading } = useFeatureFlags();
  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 py-8 pb-bottom-nav md:pb-8">
      <h1 className="mb-1 text-2xl font-bold">NPCs</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        Talk to characters who know their universe, or set yours up for a game.
      </p>
      {!isLoading && !npcsEnabled ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          This isn't available right now.
        </p>
      ) : (
        <Tabs
          value={tab ?? 'browse'}
          onValueChange={(next) =>
            void navigate({ search: next === 'create' ? { tab: 'create' } : {}, replace: true })
          }
        >
          <TabsList className="mb-4">
            <TabsTrigger value="browse">Characters</TabsTrigger>
            <TabsTrigger value="create">Create NPC</TabsTrigger>
          </TabsList>
          <TabsContent value="browse">
            <NpcDirectory />
          </TabsContent>
          {/* Stays mounted, so looking at the characters doesn't lose what was typed. */}
          <TabsContent value="create" forceMount className="data-[state=inactive]:hidden">
            <CreateNpc />
          </TabsContent>
        </Tabs>
      )}
    </main>
  );
}
