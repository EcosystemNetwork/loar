/**
 * At-a-glance use of this universe through the API: who has access, what has
 * been submitted, what licenses and royalties have brought in, and the latest
 * activity. Built from the same owner queries the other tabs use.
 */
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { trpc } from '@/utils/trpc';
import { errorMessage, formatDate, formatEth, shortWallet } from './shared';

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function sumWei(values: string[]): bigint {
  return values.reduce((acc, v) => {
    try {
      return acc + BigInt(v);
    } catch {
      return acc;
    }
  }, 0n);
}

interface Activity {
  at: string;
  text: string;
}

export function OverviewTab({ universeId }: { universeId: string }) {
  const grants = useQuery(trpc.universeApi.listGrants.queryOptions({ universeId }));
  const submissions = useQuery(trpc.universeApi.listSubmissions.queryOptions({ universeId }));
  const licenses = useQuery(trpc.universeApi.listLicenses.queryOptions({ universeId }));
  const royalties = useQuery(trpc.universeApi.listRoyaltyReports.queryOptions({ universeId }));
  const all = [grants, submissions, licenses, royalties];

  if (all.some((q) => q.isLoading)) {
    return <Loader2 className="mx-auto my-12 h-6 w-6 animate-spin text-muted-foreground" />;
  }
  const failed = all.find((q) => q.error);
  if (failed?.error)
    return <p className="text-sm text-destructive">{errorMessage(failed.error)}</p>;

  const g = grants.data ?? [];
  const s = submissions.data ?? [];
  const l = licenses.data ?? [];
  const r = royalties.data ?? [];
  const count = <T,>(xs: T[], pred: (x: T) => boolean) => xs.filter(pred).length;

  const activity: Activity[] = [
    ...g
      .filter((x) => x.status === 'pending' && x.createdAt)
      .map((x) => ({ at: x.createdAt!, text: `${shortWallet(x.grantee)} asked for access` })),
    ...s
      .filter((x) => x.createdAt)
      .map((x) => ({
        at: x.createdAt!,
        text: `${shortWallet(x.submitter)} submitted “${x.title}” (${x.status})`,
      })),
    ...l
      .filter((x) => x.startTime)
      .map((x) => ({
        at: x.startTime!,
        text: `${shortWallet(x.buyer)} bought a license for ${formatEth(x.pricePaid)}`,
      })),
    ...r
      .filter((x) => x.createdAt)
      .map((x) => ({
        at: x.createdAt!,
        text: `${shortWallet(x.licensee)} reported royalties of ${formatEth(x.amountWei)}`,
      })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 12);

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Developers with access"
          value={count(g, (x) => x.status === 'active')}
          hint={`${count(g, (x) => x.status === 'pending')} waiting`}
        />
        <Stat
          label="Submissions"
          value={s.length}
          hint={`${count(s, (x) => x.status === 'approved')} approved · ${count(s, (x) => x.status === 'pending')} to review`}
        />
        <Stat
          label="Licenses sold"
          value={l.length}
          hint={formatEth(sumWei(l.map((x) => x.pricePaid)).toString())}
        />
        <Stat
          label="Royalties reported"
          value={r.length}
          hint={formatEth(sumWei(r.map((x) => x.amountWei)).toString())}
        />
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Latest activity</h2>
        {activity.length ? (
          <ul className="divide-y rounded-lg border">
            {activity.map((a, i) => (
              <li key={i} className="flex items-center justify-between gap-4 px-4 py-2 text-sm">
                <span className="min-w-0 truncate">{a.text}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{formatDate(a.at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            Nothing yet. Share the developer docs with studios and artists who want to build with
            this universe.
          </p>
        )}
      </section>
    </div>
  );
}
