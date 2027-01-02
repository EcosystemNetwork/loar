/**
 * /admin/gpu — see every GPU (machines, jobs, balances, payouts) and run the
 * shared-GPU trial: approve hosts, settle bad-clip reports, add balance, and
 * record payouts sent by hand. See docs/shared-gpu.md.
 */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { AdminFleet } from '@/components/gpu/AdminFleet';
import { usd } from '@/components/gpu/usd';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { AccountName } from '@/components/AccountName';

export const Route = createFileRoute('/admin/gpu')({
  beforeLoad: ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/admin/gpu' } });
    }
  },
  component: AdminGpuPage,
});

const QUERY_KEY = ['admin', 'gpu'];
type Overview = Awaited<ReturnType<typeof trpcClient.gpu.admin.overview.query>>;

/** Run an admin mutation, then refresh the page's data. */
function useAdminAction<T>(mutationFn: (input: T) => Promise<unknown>, done: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => toast.success(done),
    onError: (err: Error) => toast.error(err.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}

function AdminGpuPage() {
  const { isAuthenticated } = useWalletAuth();
  // The server decides who is an admin; everyone else gets its error here.
  const overview = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => trpcClient.gpu.admin.overview.query(),
    enabled: isAuthenticated,
    retry: false,
  });

  return (
    <div className="container mx-auto max-w-6xl px-4 py-10 space-y-8">
      <h1 className="text-3xl font-bold tracking-tight">GPUs</h1>
      <AdminFleet enabled={isAuthenticated} />
      <h2 className="text-2xl font-semibold tracking-tight pt-4">Shared GPU trial</h2>
      {overview.isError && <p className="text-destructive">{overview.error.message}</p>}
      {overview.data && (
        <>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Hosts</h2>
            {overview.data.hosts.length === 0 && (
              <p className="text-sm text-muted-foreground">Nobody has asked to join yet.</p>
            )}
            {overview.data.hosts.map((host) => (
              <HostCard key={host.uid} host={host} />
            ))}
          </section>
          <Reports reports={overview.data.reports} />
          <GrantForm />
        </>
      )}
    </div>
  );
}

function HostCard({ host }: { host: Overview['hosts'][number] }) {
  const [reference, setReference] = useState('');
  const update = useAdminAction(
    (change: { status?: 'approved' | 'suspended'; taxForm?: boolean; sanctionsCheck?: boolean }) =>
      trpcClient.gpu.admin.updateHost.mutate({ uid: host.uid, ...change }),
    'Host updated'
  );
  const pay = useAdminAction(
    () =>
      trpcClient.gpu.admin.recordPayout.mutate({
        hostUid: host.uid,
        expectedMicros: host.payableMicros,
        reference,
      }),
    'Payout recorded'
  );
  const cleared = host.taxForm && host.sanctionsCheck;

  return (
    <Card>
      <CardContent className="space-y-3 pt-6 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium break-all">
              <AccountName uid={host.uid} link showId />
            </p>
            <p className="text-muted-foreground break-all">
              {host.contact} · {host.status}
            </p>
          </div>
          {host.status === 'approved' ? (
            <Button
              variant="outline"
              disabled={update.isPending}
              onClick={() => update.mutate({ status: 'suspended' })}
            >
              Suspend
            </Button>
          ) : (
            <Button
              disabled={update.isPending}
              onClick={() => update.mutate({ status: 'approved' })}
            >
              Approve
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={host.taxForm}
              disabled={update.isPending}
              onChange={(e) => update.mutate({ taxForm: e.target.checked })}
            />
            Tax form on file
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={host.sanctionsCheck}
              disabled={update.isPending}
              onChange={(e) => update.mutate({ sanctionsCheck: e.target.checked })}
            />
            Sanctions check passed
          </label>
        </div>
        {host.payableMicros > 0 && (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              pay.mutate(undefined);
            }}
          >
            <span>
              Owed: <strong>{usd(host.payableMicros)}</strong>
            </span>
            <Input
              className="w-64"
              aria-label="Payment reference"
              placeholder="Reference of the payment you sent"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
            <Button
              type="submit"
              disabled={!cleared || reference.trim().length < 3 || pay.isPending}
            >
              Mark as paid
            </Button>
            {!cleared && (
              <span className="text-muted-foreground">Needs the tax form and check first.</span>
            )}
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function Reports({ reports }: { reports: Overview['reports'] }) {
  const resolve = useAdminAction(
    (input: { jobId: string; outcome: 'refund' | 'release' }) =>
      trpcClient.gpu.admin.resolveReport.mutate(input),
    'Report closed'
  );
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Reported clips</h2>
      {reports.length === 0 && <p className="text-sm text-muted-foreground">None open.</p>}
      {reports.map((r) => (
        <Card key={r.jobId}>
          <CardContent className="space-y-3 pt-6 text-sm">
            <p className="break-words">{r.reason}</p>
            <p className="text-muted-foreground break-all">
              Clip {r.jobId} · {usd(r.priceMicros)} · creator {r.creatorUid} · host {r.hostUid}
            </p>
            <div className="flex gap-2">
              <Button
                disabled={resolve.isPending}
                onClick={() => resolve.mutate({ jobId: r.jobId, outcome: 'refund' })}
              >
                Refund creator
              </Button>
              <Button
                variant="outline"
                disabled={resolve.isPending}
                onClick={() => resolve.mutate({ jobId: r.jobId, outcome: 'release' })}
              >
                Clip is fine, pay host
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </section>
  );
}

function GrantForm() {
  const [uid, setUid] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const grant = useAdminAction(async () => {
    await trpcClient.gpu.admin.grant.mutate({
      requestId,
      uid: uid.trim(),
      cents: Math.round(Number(amount) * 100),
      note: note.trim(),
    });
    // A failed or repeated click reuses the id, so it can't add balance twice.
    setRequestId(crypto.randomUUID());
    setAmount('');
  }, 'Balance updated');
  const valid = uid.trim() && note.trim() && Math.round(Number(amount) * 100) !== 0;

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Add balance</h2>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          grant.mutate(undefined);
        }}
      >
        <Input
          className="w-80"
          aria-label="Account id"
          placeholder="Account id"
          value={uid}
          onChange={(e) => setUid(e.target.value)}
        />
        <Input
          className="w-28"
          type="number"
          step="0.01"
          aria-label="Amount in dollars"
          placeholder="Dollars"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Input
          className="w-56"
          aria-label="Reason"
          placeholder="Reason"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Button type="submit" disabled={!valid || Number.isNaN(Number(amount)) || grant.isPending}>
          Add
        </Button>
      </form>
    </section>
  );
}
