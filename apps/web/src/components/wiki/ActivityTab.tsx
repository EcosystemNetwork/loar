/** Wiki "Activity" tab: recent public activity in approved universes. */
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { Activity } from 'lucide-react';
import { ActivityRow } from '@/components/ActivityRow';

export function ActivityTab() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['wiki', 'activity'],
    queryFn: () => trpcClient.social.getGlobalFeed.query({ limit: 50, approvedOnly: true }),
  });
  const events = data?.events ?? [];

  if (isLoading) {
    return <div className="text-center py-12 text-muted-foreground">Loading…</div>;
  }
  if (isError) {
    return <div className="text-center py-12 text-muted-foreground">Failed to load activity</div>;
  }
  if (events.length === 0) {
    return (
      <div className="text-center py-16 text-muted-foreground">
        <Activity className="h-8 w-8 mx-auto mb-3 text-muted-foreground/50" />
        <p>Quiet at the moment.</p>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      {events.map((event) => (
        <ActivityRow key={event.id} event={event} />
      ))}
    </div>
  );
}
