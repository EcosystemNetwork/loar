/**
 * Shared GPUs on the My GPU page: a creator's prepaid balance and clips, and a
 * host's application and earnings. See docs/shared-gpu.md.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';
import { StripeCardForm, stripePromise } from '@/components/StripeCardForm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { trpcClient } from '@/utils/trpc';
import { HostEarnings } from './HostEarnings';
import { usd } from './usd';

type Sharing = Awaited<ReturnType<typeof trpcClient.gpu.sharing.query>>;

const onError = (err: Error) => toast.error(err.message);

export function SharedGpuSection({ data }: { data: Sharing }) {
  const usedBefore =
    data.clips.length > 0 ||
    data.earnings.clips > 0 ||
    data.wallet.availableMicros !== 0 ||
    data.wallet.heldMicros !== 0;
  if (!data.enabled && !usedBefore) return null;

  return (
    <>
      <Balance data={data} />
      <Hosting data={data} />
    </>
  );
}

function Balance({ data }: { data: Sharing }) {
  const queryClient = useQueryClient();
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['gpu', 'sharing'] });
  const topup = useMutation({
    mutationFn: (amount: 5 | 10 | 25) => trpcClient.gpu.createTopup.mutate({ usd: amount }),
    onSuccess: (r) => setClientSecret(r.clientSecret),
    onError,
  });
  const report = useMutation({
    mutationFn: (input: { jobId: string; reason: string }) =>
      trpcClient.gpu.reportClip.mutate(input),
    onSuccess: () => {
      toast.success('Reported. We will review it and refund you if the clip is bad.');
      void refresh();
    },
    onError,
  });

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Use a shared GPU</h2>
      {data.enabled && (
        <p className="text-sm">
          <Link to="/gpu-studio" className="underline">
            Open the shared GPU studio
          </Link>{' '}
          to make images, clips and music with other models.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        No GPU? Pick <strong>Wan 2.2 (Shared GPU)</strong> as the video model and another member's
        machine renders your clip: {usd(data.priceMicros['480p'])} at 480p,{' '}
        {usd(data.priceMicros['720p'])} at 720p. You pay only for clips that finish. The GPU's owner
        can see your prompt and the clip, so don't use it for anything private.
      </p>
      <p>
        Balance: <strong>{usd(data.wallet.availableMicros)}</strong>
        {data.wallet.heldMicros > 0 && (
          <span className="text-muted-foreground">
            {' '}
            · {usd(data.wallet.heldMicros)} reserved for clips in progress
          </span>
        )}
      </p>

      {data.enabled && stripePromise && !clientSecret && (
        <div className="flex flex-wrap gap-2">
          {data.topupUsd.map((amount) => (
            <Button
              key={amount}
              variant="outline"
              disabled={topup.isPending}
              onClick={() => topup.mutate(amount)}
            >
              Add ${amount}
            </Button>
          ))}
        </div>
      )}
      {data.enabled && !stripePromise && (
        <p className="text-sm text-muted-foreground">Card payments are not available yet.</p>
      )}
      {clientSecret && (
        <StripeCardForm
          clientSecret={clientSecret}
          onSuccess={() => {
            setClientSecret(null);
            toast.success('Payment received. Your balance updates in a few seconds.');
            void refresh();
          }}
          onCancel={() => setClientSecret(null)}
        />
      )}

      {data.clips.length > 0 && (
        <ul className="divide-y divide-border text-sm">
          {data.clips.map((clip) => (
            <li key={clip.jobId} className="flex items-center justify-between gap-4 py-2">
              <span>
                {clip.createdAt ? new Date(clip.createdAt).toLocaleString() : 'Clip'} ·{' '}
                {usd(clip.priceMicros)}
                {clip.state !== 'paid' && (
                  <span className="text-muted-foreground"> · {clip.state}</span>
                )}
              </span>
              {clip.canReport && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={report.isPending}
                  onClick={() => {
                    const reason = window.prompt('What is wrong with this clip?')?.trim();
                    if (reason) report.mutate({ jobId: clip.jobId, reason });
                  }}
                >
                  Report bad clip
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Hosting({ data }: { data: Sharing }) {
  const queryClient = useQueryClient();
  const [contact, setContact] = useState('');
  const [accepted, setAccepted] = useState(false);
  const request = useMutation({
    mutationFn: (email: string) =>
      trpcClient.gpu.requestHosting.mutate({ contact: email, acceptTerms: true }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['gpu', 'sharing'] }),
    onError,
  });
  const hostStatus = data.host?.status ?? null;

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Earn with your GPU</h2>
      {hostStatus === null && data.enabled && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            request.mutate(contact);
          }}
        >
          <p className="text-sm text-muted-foreground">
            This is a small, invite-only trial. You get {data.hostSharePercent}% of each clip's
            price. At these prices expect pocket change: a slow card can cost more in electricity
            than it earns. Payouts are sent by hand, at least 7 days after a clip, once we have your
            tax form.
          </p>
          <Input
            aria-label="Email for payouts"
            placeholder="Email we can reach you on about payouts"
            value={contact}
            maxLength={200}
            onChange={(e) => setContact(e.target.value)}
          />
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
            />
            I will not keep, share or reuse other people's prompts or clips. LOAR removes each one
            from this machine after upload; if it can't, I will.
          </label>
          <Button
            type="submit"
            disabled={!accepted || contact.trim().length < 3 || request.isPending}
          >
            Ask to join
          </Button>
        </form>
      )}
      {hostStatus === null && !data.enabled && (
        <p className="text-sm text-muted-foreground">Sharing is not open right now.</p>
      )}
      {hostStatus === 'requested' && (
        <p className="text-sm text-muted-foreground">Your request to join is waiting for review.</p>
      )}
      {hostStatus === 'suspended' && (
        <p className="text-sm text-muted-foreground">Sharing is paused on your account.</p>
      )}
      {hostStatus === 'approved' && (
        <p className="text-sm text-muted-foreground">
          You're approved. Tick "Render other people's clips and storyboards" on a GPU above and
          keep <code>loar gpu start</code> running. Your own clips always go first.{' '}
          {data.waitingClips === 0
            ? 'No shared clips are waiting right now.'
            : `${data.waitingClips} shared ${data.waitingClips === 1 ? 'clip is' : 'clips are'} waiting right now.`}
        </p>
      )}
      {(hostStatus === 'approved' || hostStatus === 'requested') && data.host && (
        <button
          type="button"
          className="text-sm text-muted-foreground underline"
          disabled={request.isPending}
          onClick={() => {
            const next = window.prompt('Email for payouts', data.host!.contact)?.trim();
            if (next && next.length >= 3 && next !== data.host!.contact) request.mutate(next);
          }}
        >
          Payout contact: {data.host.contact} (change)
        </button>
      )}
      {data.earnings.clips > 0 && <HostEarnings data={data} />}
    </section>
  );
}
