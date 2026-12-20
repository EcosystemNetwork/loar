import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { allEntitiesKey, fetchAllEntities } from './fetchAll';
import { isRoster, toRosterEntry, type RosterEntry } from './roster';
import type { WikiEntity } from './types';

const STALE_TIME = 5 * 60 * 1000;
const SAMPLE_SIZE = 12;

/**
 * Loads a universe's people as a bookable roster. A small sample (the same
 * query the front page makes, so it is cached once) decides whether the
 * universe is a roster at all; only then is everyone fetched.
 */
export function useRoster(universeAddress: string | undefined): {
  isRoster: boolean;
  isLoading: boolean;
  error: Error | null;
  entries: RosterEntry[];
} {
  const sample = useQuery({
    queryKey: ['wiki', 'front', universeAddress ?? 'global', 'person'],
    queryFn: () =>
      trpcClient.entities.list.query({
        universeAddress: universeAddress!,
        kind: 'person',
        limit: SAMPLE_SIZE,
      }),
    enabled: !!universeAddress,
    staleTime: STALE_TIME,
  });
  const roster =
    !!universeAddress && isRoster((sample.data?.entities ?? []) as unknown as WikiEntity[]);
  const all = useQuery({
    queryKey: allEntitiesKey('person', universeAddress),
    queryFn: () => fetchAllEntities('person', universeAddress),
    enabled: roster,
    staleTime: STALE_TIME,
  });
  const entries = useMemo(
    () => (roster ? (all.data?.entities ?? []).map(toRosterEntry) : []),
    [roster, all.data]
  );
  return { isRoster: roster, isLoading: roster && all.isLoading, error: all.error, entries };
}

/** Enough to compare side by side without the columns becoming unreadable. */
export const SHORTLIST_MAX = 6;
const EMPTY = '[]';
const listeners = new Set<() => void>();
// Falls back to memory when storage is blocked, so the shortlist still works for the visit.
const memory = new Map<string, string>();

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? EMPTY;
  } catch {
    return memory.get(key) ?? EMPTY;
  }
}

function write(key: string, ids: string[]) {
  const raw = JSON.stringify(ids);
  memory.set(key, raw);
  try {
    localStorage.setItem(key, raw);
  } catch {
    /* memory copy is enough */
  }
  listeners.forEach((l) => l());
}

function parseIds(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** Creators picked for comparison, kept per universe in this browser. */
export function useShortlist(universeAddress: string) {
  const key = `loar:shortlist:${universeAddress}`;
  const raw = useSyncExternalStore(subscribe, () => read(key));
  const ids = useMemo(() => parseIds(raw), [raw]);
  /** Returns false when the shortlist is already full. */
  const toggle = useCallback(
    (id: string): boolean => {
      const current = parseIds(read(key));
      if (current.includes(id)) {
        write(
          key,
          current.filter((x) => x !== id)
        );
        return true;
      }
      if (current.length >= SHORTLIST_MAX) return false;
      write(key, [...current, id]);
      return true;
    },
    [key]
  );
  const clear = useCallback(() => write(key, []), [key]);
  return { ids, toggle, clear };
}
