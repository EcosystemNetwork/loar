/**
 * /npcs: every character you can talk to. Yours come first, with a way to set
 * them up for games. Shown only while the admin's AI showrunner switch is on.
 */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { NpcDirectory } from '@/components/story/NpcDirectory';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/npcs')({
  head: () => pageHead('NPCs', 'Talk to characters from LOAR universes and put yours in games.'),
  beforeLoad: ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/npcs' } });
    }
  },
  component: NpcsPage,
});

function NpcsPage() {
  const { showrunnerEnabled, isLoading } = useFeatureFlags();
  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 py-8 pb-bottom-nav md:pb-8">
      <h1 className="mb-1 text-2xl font-bold">NPCs</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        Talk to characters who know their universe, or set yours up for a game.
      </p>
      {!isLoading && !showrunnerEnabled ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          This isn't available right now.
        </p>
      ) : (
        <NpcDirectory />
      )}
    </main>
  );
}
