/** One line of the public activity history: who did what, linked to the thing. */
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@loar/shared/trpc';

export type ActivityEvent =
  inferRouterOutputs<AppRouter>['social']['getGlobalFeed']['events'][number];

const ACTIONS: Record<ActivityEvent['eventType'], string> = {
  created_universe: 'created the universe',
  created_content: 'published',
  published_episode: 'published the episode',
  created_character: 'created the character',
  created_entity: 'added to the wiki',
  listed_item: 'listed for sale',
  created_proposal: 'started the poll',
  commented: 'commented on',
  followed_user: 'followed',
};

function TargetLink({ event, children }: { event: ActivityEvent; children: ReactNode }) {
  const className = 'text-primary hover:underline';
  const { targetType, targetId, universeId } = event;
  if (targetType === 'episode') {
    return (
      <Link to="/episode/$id" params={{ id: targetId }} className={className}>
        {children}
      </Link>
    );
  }
  if (targetType === 'entity') {
    return (
      <Link to="/wiki/entity/$id" params={{ id: targetId }} className={className}>
        {children}
      </Link>
    );
  }
  if (targetType === 'listing') {
    return (
      <Link to="/product/$id" params={{ id: targetId }} className={className}>
        {children}
      </Link>
    );
  }
  if (targetType === 'user' && targetId) {
    return (
      <Link to="/profile/$username" params={{ username: targetId }} className={className}>
        {children}
      </Link>
    );
  }
  if (targetType === 'poll' && universeId) {
    return (
      <Link to="/universe/$address/polls" params={{ address: universeId }} className={className}>
        {children}
      </Link>
    );
  }
  // Clips have no page of their own, so they open the universe they belong to.
  if ((targetType === 'universe' || targetType === 'content') && universeId) {
    return (
      <Link to="/universe/$id/watch" params={{ id: universeId }} className={className}>
        {children}
      </Link>
    );
  }
  return <span className="font-medium">{children}</span>;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ActivityRow({ event }: { event: ActivityEvent }) {
  // Accounts with no name set come through as a shortened id, which means
  // nothing to a reader.
  const name =
    event.actorDisplayName && !/^0x[0-9a-f]/i.test(event.actorDisplayName)
      ? event.actorDisplayName
      : 'A LOAR creator';
  const showUniverse = event.universeId && event.universeName && event.targetType !== 'universe';

  return (
    <div className="flex items-start gap-3 p-3 rounded-lg hover:bg-muted/50 transition-colors">
      <div
        aria-hidden
        className="w-9 h-9 rounded-full bg-muted flex items-center justify-center text-sm font-medium text-muted-foreground flex-shrink-0"
      >
        {name[0].toUpperCase()}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm break-words">
          {event.actorUsername ? (
            <Link
              to="/profile/$username"
              params={{ username: event.actorUsername }}
              className="font-medium hover:underline"
            >
              {name}
            </Link>
          ) : (
            <span className="font-medium">{name}</span>
          )}{' '}
          <span className="text-muted-foreground">{ACTIONS[event.eventType]}</span>{' '}
          <TargetLink event={event}>{event.targetTitle || 'Untitled'}</TargetLink>
          {showUniverse && (
            <span className="text-muted-foreground">
              {' '}
              in{' '}
              <Link
                to="/universe/$id/watch"
                params={{ id: event.universeId! }}
                className="hover:underline"
              >
                {event.universeName}
              </Link>
            </span>
          )}
        </p>
        <time dateTime={event.createdAt} className="block text-xs text-muted-foreground mt-0.5">
          {formatTime(event.createdAt)}
        </time>
      </div>
    </div>
  );
}
