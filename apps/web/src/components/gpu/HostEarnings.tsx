/** A host's totals, recent clips and payouts on the My GPU page. */
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { trpcClient } from '@/utils/trpc';
import { usd } from './usd';

type Sharing = Awaited<ReturnType<typeof trpcClient.gpu.sharing.query>>;

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '');

export function HostEarnings({ data }: { data: Sharing }) {
  const { earnings, host } = data;
  const history = useQuery({
    queryKey: ['gpu', 'host-history', earnings.clips, earnings.paid],
    queryFn: () => trpcClient.gpu.hostHistory.query(),
  });

  return (
    <div className="space-y-4 text-sm">
      <Card>
        <CardContent className="grid grid-cols-2 gap-4 pt-6 sm:grid-cols-4">
          <Stat label="In 7-day hold" value={usd(earnings.waiting)} />
          <Stat label="Ready to pay" value={usd(earnings.ready)} />
          <Stat label="Under review" value={usd(earnings.disputed)} />
          <Stat label="Paid" value={usd(earnings.paid)} />
        </CardContent>
      </Card>
      {earnings.hourly > 0 && (
        <p className="text-muted-foreground">
          Your GPUs earn <strong>{usd(earnings.hourly)}</strong> for each hour they spend rendering
          shared clips, before electricity.
        </p>
      )}
      {earnings.ready > 0 && host && !(host.taxForm && host.sanctionsCheck) && (
        <p className="text-violet-400">
          Before we can pay you we need your tax form. We will write to {host.contact}.
        </p>
      )}

      {history.isError && <p className="text-destructive">Could not load your clips.</p>}
      {history.data && history.data.payouts.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">Payouts</h3>
          <ul className="divide-y divide-border">
            {history.data.payouts.map((p) => (
              <li key={p.id} className="flex justify-between gap-4 py-2">
                <span className="min-w-0 break-words">
                  {date(p.createdAt)} · {p.reference}
                </span>
                <span>{usd(p.micros)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {history.data && history.data.clips.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">Recent clips</summary>
          <ul className="mt-2 divide-y divide-border">
            {history.data.clips.map((clip) => (
              <li key={clip.jobId} className="flex justify-between gap-4 py-2">
                <span>
                  {date(clip.createdAt)}
                  {clip.width && ` · ${clip.width}×${clip.height}`}
                  {clip.renderMs > 0 && ` · ${Math.round(clip.renderMs / 1000)}s`}
                  <span className="text-muted-foreground">
                    {' · '}
                    {clip.state === 'held' ? `held until ${date(clip.availableAt)}` : clip.state}
                  </span>
                </span>
                <span className={clip.state === 'refunded' ? 'line-through' : undefined}>
                  {usd(clip.micros)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-muted-foreground">{label}</p>
      <p className="font-medium">{value}</p>
    </div>
  );
}
