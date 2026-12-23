/**
 * Quests — the Feature Tour and every other quest, full page.
 */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { QuestsPanel } from '@/components/QuestsPanel';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/quests')({
  head: () => pageHead('Quests', 'Try every part of LOAR and earn credits.'),
  beforeLoad: ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/quests' } });
    }
  },
  component: QuestsPage,
});

function QuestsPage() {
  return (
    <div className="container mx-auto max-w-4xl px-4 py-8">
      <QuestsPanel variant="full" />
    </div>
  );
}
