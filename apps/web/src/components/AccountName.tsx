import { Link } from '@tanstack/react-router';
import type { MouseEvent } from 'react';
import { useAccountName } from '@/hooks/useAccountName';

interface AccountNameProps {
  uid: string | null | undefined;
  /** Link to the person's profile. */
  link?: boolean;
  /** Admin pages: show the account ID on hover. */
  showId?: boolean;
  className?: string;
}

/** Shows who an account is by username. Give it the account ID. */
export function AccountName({ uid, link, showId, className }: AccountNameProps) {
  const { label, username } = useAccountName(uid);
  const title = showId ? (uid ?? undefined) : undefined;
  if (link && username) {
    return (
      <Link
        to="/profile/$username"
        params={{ username }}
        className={className ?? 'hover:underline'}
        title={title}
        onClick={(e: MouseEvent) => e.stopPropagation()}
      >
        {label}
      </Link>
    );
  }
  return (
    <span className={className} title={title}>
      {uid ? label || '…' : '—'}
    </span>
  );
}
