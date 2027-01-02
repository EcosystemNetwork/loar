/** The username to show for an account. Account IDs (`0x…`) are never shown to visitors. */
import { queryOptions, useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';

const ACCOUNT_ID = /^0x[0-9a-f]{40}$/i;

const accountKey = (uid: string) => (ACCOUNT_ID.test(uid) ? uid.toLowerCase() : uid);

/** Lookups made together are sent as one request (httpBatchLink). */
export const accountNameQuery = (uid: string) =>
  queryOptions({
    queryKey: ['account-name', accountKey(uid)],
    queryFn: () => trpcClient.profiles.nameOf.query({ uid: accountKey(uid) }),
    staleTime: 5 * 60_000,
  });

type NameResult = { data?: { username: string | null; name: string }; isPending: boolean };

/** `@username`, or empty while it loads. */
export function accountLabel({ data, isPending }: NameResult): string {
  if (data) return data.username ? `@${data.username}` : data.name;
  return isPending ? '' : 'Unnamed creator';
}

export function useAccountName(uid: string | null | undefined) {
  const query = useQuery({ ...accountNameQuery(uid ?? ''), enabled: !!uid });
  return { label: uid ? accountLabel(query) : '', username: query.data?.username ?? null };
}

/** The signed-in person's own name. */
export function useMyName() {
  const { address } = useWalletAuth();
  return useAccountName(address);
}

/** The account ID behind a typed username. Also takes an ID, for people who saved one. */
export async function findAccountId(input: string): Promise<string> {
  const value = input.trim().replace(/^@/, '');
  if (ACCOUNT_ID.test(value)) return value.toLowerCase();
  const profile = value ? await trpcClient.profiles.getByUsername.query({ username: value }) : null;
  if (!profile) throw new Error(`There is no account called @${value}`);
  return profile.id;
}
