/**
 * Admin view of every GPU: machines, recent jobs, balances and payouts.
 * Read-only; data from gpu.admin.fleet.
 */
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { trpcClient } from '@/utils/trpc';
import { usd } from './usd';
import { AccountName } from '@/components/AccountName';

type Fleet = Awaited<ReturnType<typeof trpcClient.gpu.admin.fleet.query>>;
type Agent = Fleet['agents'][number];
type Job = Fleet['jobs'][number];

const short = (id: string | null | undefined) =>
  !id ? '—' : id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;
const ago = (isoTime: string | null) => {
  if (!isoTime) return '—';
  const s = Math.round((Date.now() - new Date(isoTime).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const secs = (ms: number | null | undefined) => (ms == null ? '—' : `${(ms / 1000).toFixed(0)}s`);
const gb = (mb: number | null) => (mb == null ? '—' : `${Math.round(mb / 1024)} GB`);

const STATUS_STYLE: Record<Job['status'], string> = {
  queued: 'text-violet-500',
  leased: 'text-sky-500',
  completed: 'text-emerald-500',
  failed: 'text-destructive',
  cancelled: 'text-muted-foreground',
};
const STATUS_LABEL: Record<Job['status'], string> = {
  queued: 'Queued',
  leased: 'Rendering',
  completed: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** A machine ID. People are shown with AccountName. */
function Uid({ id }: { id: string | null }) {
  if (!id) return <span>—</span>;
  return (
    <button
      type="button"
      title={`${id} (click to copy)`}
      className="font-mono underline decoration-dotted"
      onClick={() => void navigator.clipboard?.writeText(id)}
    >
      {short(id)}
    </button>
  );
}

export function AdminFleet({ enabled }: { enabled: boolean }) {
  const fleet = useQuery({
    queryKey: ['admin', 'gpu', 'fleet'],
    queryFn: () => trpcClient.gpu.admin.fleet.query({ jobLimit: 300 }),
    enabled,
    retry: false,
    refetchInterval: 15_000,
  });

  if (fleet.isError) return <p className="text-destructive">{fleet.error.message}</p>;
  if (!fleet.data) return <p className="text-sm text-muted-foreground">Loading GPU data…</p>;
  const { totals } = fleet.data;

  return (
    <section className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Machines online" value={`${totals.online} / ${totals.machines}`} />
        <Stat label="Owners" value={totals.owners} />
        <Stat label="Sharing now" value={totals.sharing} />
        <Stat label="Hosts approved" value={`${totals.approvedHosts} / ${totals.hosts}`} />
        <Stat label="Queued / rendering" value={`${totals.queued} / ${totals.rendering}`} />
        <Stat
          label={`Done / failed (last ${totals.jobsShown})`}
          value={`${totals.completed} / ${totals.failed}`}
        />
        <Stat
          label="Creator balances (held)"
          value={`${usd(totals.walletAvailableMicros)} (${usd(totals.walletHeldMicros)})`}
        />
        <Stat
          label="Hosts owed / paid"
          value={`${usd(totals.hostPendingMicros)} / ${usd(totals.hostPaidMicros)}`}
        />
        <Stat label="Disputed host earnings" value={usd(totals.hostDisputedMicros)} />
        <Stat label="LOAR share of shared clips" value={usd(totals.platformMicros)} />
      </div>

      <Tabs defaultValue="machines">
        <TabsList>
          <TabsTrigger value="machines">Machines ({fleet.data.agents.length})</TabsTrigger>
          <TabsTrigger value="jobs">Jobs ({fleet.data.jobs.length})</TabsTrigger>
          <TabsTrigger value="wallets">Balances ({fleet.data.wallets.length})</TabsTrigger>
          <TabsTrigger value="payouts">Payouts ({fleet.data.payouts.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="machines">
          <Machines agents={fleet.data.agents} />
        </TabsContent>
        <TabsContent value="jobs">
          <Jobs jobs={fleet.data.jobs} />
        </TabsContent>
        <TabsContent value="wallets">
          <Table
            head={['Account', 'Available', 'Held']}
            rows={fleet.data.wallets.map((w) => [
              <AccountName key="u" uid={w.uid} showId />,
              usd(w.availableMicros),
              usd(w.heldMicros),
            ])}
            empty="No balances."
          />
        </TabsContent>
        <TabsContent value="payouts">
          <Table
            head={['When', 'Host', 'Amount', 'Reference', 'By']}
            rows={fleet.data.payouts.map((p) => [
              ago(p.createdAt),
              <AccountName key="h" uid={p.hostUid} showId />,
              usd(p.micros),
              p.reference,
              <AccountName key="a" uid={p.adminUid} showId />,
            ])}
            empty="No payouts yet."
          />
        </TabsContent>
      </Tabs>
      {fleet.dataUpdatedAt > 0 && (
        <p className="text-xs text-muted-foreground">
          Updated {new Date(fleet.dataUpdatedAt).toLocaleTimeString()} · refreshes every 15s
        </p>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  );
}

function Machines({ agents }: { agents: Agent[] }) {
  if (!agents.length) return <p className="text-sm text-muted-foreground">No GPUs connected.</p>;
  return (
    <div className="space-y-3">
      {agents.map((a) => (
        <Card key={a.id}>
          <CardContent className="space-y-2 p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">
                <span
                  className={`mr-2 inline-block h-2 w-2 rounded-full ${
                    a.online ? 'bg-emerald-500' : 'bg-muted-foreground/40'
                  }`}
                  aria-label={a.online ? 'Online' : 'Offline'}
                />
                {a.name || 'Unnamed'} · {a.gpuName ?? 'Unknown GPU'} · {gb(a.vramMb)}
              </p>
              <p className="text-muted-foreground">
                {a.online ? (a.busy ? 'Online, owner busy' : 'Online') : 'Offline'} · seen{' '}
                {ago(a.lastSeenAt)}
              </p>
            </div>
            <p className="text-muted-foreground">
              Owner <AccountName uid={a.ownerUid} showId /> · machine <Uid id={a.id} /> · app{' '}
              {a.version ?? '—'} · connected {ago(a.createdAt)}
            </p>
            <p>
              {a.shared ? (
                <>
                  Sharing{a.idle ? ` (paused: ${a.idle})` : ''} · {a.sharedDone} shared done ·{' '}
                  {a.sharedFailed} failed
                  {a.failuresInARow ? ` · ${a.failuresInARow} failures in a row` : ''}
                </>
              ) : (
                'Not sharing'
              )}{' '}
              · {a.completedJobs} jobs total
            </p>
            {a.lastRender && (
              <p className="text-muted-foreground">
                Last render: {a.lastRender.workflow}
                {a.lastRender.width ? ` ${a.lastRender.width}×${a.lastRender.height}` : ''} in{' '}
                {secs(a.lastRender.renderMs)}
              </p>
            )}
            {a.lastFailure && (
              <p className="text-destructive break-words">Last failure: {a.lastFailure}</p>
            )}
            <div className="flex flex-wrap gap-1">
              {a.workflows.length ? (
                a.workflows.map((w) => (
                  <span key={w.id} className="rounded bg-muted px-2 py-0.5 text-xs" title={w.id}>
                    {w.label}
                  </span>
                ))
              ) : (
                <span className="text-xs text-muted-foreground">No models ready</span>
              )}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function Jobs({ jobs }: { jobs: Job[] }) {
  const [status, setStatus] = useState<'all' | Job['status']>('all');
  const [pool, setPool] = useState<'all' | 'own' | 'shared'>('all');
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return jobs.filter(
      (j) =>
        (status === 'all' || j.status === status) &&
        (pool === 'all' || (pool === 'shared') === j.shared) &&
        (!needle ||
          [j.id, j.ownerUid, j.hostUid, j.agentId, j.prompt, j.workflow, j.error]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(needle)))
    );
  }, [jobs, status, pool, q]);
  const select = 'rounded-md border border-input bg-background px-2 py-1 text-sm';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <select
          className={select}
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
          aria-label="Status"
        >
          <option value="all">All statuses</option>
          {(Object.keys(STATUS_LABEL) as Job['status'][]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <select
          className={select}
          value={pool}
          onChange={(e) => setPool(e.target.value as typeof pool)}
          aria-label="Own or shared"
        >
          <option value="all">Own and shared</option>
          <option value="own">Own GPU</option>
          <option value="shared">Shared</option>
        </select>
        <Input
          className="h-8 w-64"
          placeholder="Search id, account, prompt, error"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <Table
        head={['When', 'Model', 'Status', 'Owner', 'Ran on', 'Price', 'Time', 'Prompt / error']}
        rows={shown.map((j) => [
          ago(j.createdAt),
          <span key="m" title={j.workflow}>
            {j.label}
            {j.size ? <span className="text-muted-foreground"> {j.size}</span> : null}
          </span>,
          <span key="s" className={STATUS_STYLE[j.status]}>
            {STATUS_LABEL[j.status]}
            {j.status === 'leased' ? ` ${j.progress}%` : ''}
            {j.attempts > 1 ? ` (try ${j.attempts})` : ''}
          </span>,
          <AccountName key="o" uid={j.ownerUid} showId />,
          j.shared ? (
            <span key="h">
              host <AccountName uid={j.hostUid} showId />
            </span>
          ) : (
            <Uid key="a" id={j.agentId} />
          ),
          j.shared ? usd(j.priceMicros) : 'Free',
          secs(j.totalMs),
          <span key="p" className="block max-w-xs">
            {j.error ? (
              <span className="text-destructive break-words">{j.error}</span>
            ) : (
              <span className="line-clamp-2 break-words" title={j.prompt}>
                {j.prompt || '—'}
              </span>
            )}
            {j.resultUrl && (
              <a href={j.resultUrl} target="_blank" rel="noreferrer" className="text-xs underline">
                Result
              </a>
            )}
          </span>,
        ])}
        empty="No jobs match."
      />
    </div>
  );
}

function Table({
  head,
  rows,
  empty,
}: {
  head: string[];
  rows: React.ReactNode[][];
  empty: string;
}) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i} className="border-t border-border align-top">
              {cells.map((c, k) => (
                <td key={k} className="px-3 py-2">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
