/**
 * /gpu-studio — order an image, a clip or a song on another member's GPU.
 * Each model runs only on machines that have it; the price is held from the
 * shared-GPU balance and charged when the result arrives. See docs/shared-gpu.md.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Cpu, Download, Image as ImageIcon, Music, Video, X } from 'lucide-react';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { WalletConnectButton } from '@/components/wallet-connect-button';
import { usd } from '@/components/gpu/usd';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/gpu-studio')({
  head: () =>
    pageHead(
      'Shared GPU studio',
      'Order images, clips and music rendered on another member’s graphics card.'
    ),
  component: GpuStudioPage,
});

type Models = Awaited<ReturnType<typeof trpcClient.gpu.sharedModels.query>>;
type Model = Models['models'][number];
type Order = Awaited<ReturnType<typeof trpcClient.gpu.sharedOrder.query>>;
type Kind = Model['kind'];

const KINDS: { kind: Kind; label: string; Icon: typeof ImageIcon }[] = [
  { kind: 'image', label: 'Image', Icon: ImageIcon },
  { kind: 'video', label: 'Video', Icon: Video },
  { kind: 'music', label: 'Music', Icon: Music },
];
const ORDERS_KEY = ['gpu', 'sharedOrders'];
const field = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

function GpuStudioPage() {
  const { address } = useWalletAuth();
  const models = useQuery({
    queryKey: ['gpu', 'sharedModels'],
    queryFn: () => trpcClient.gpu.sharedModels.query(),
    enabled: Boolean(address),
    refetchInterval: 20_000,
  });
  const sharing = useQuery({
    queryKey: ['gpu', 'sharing'],
    queryFn: () => trpcClient.gpu.sharing.query(),
    enabled: Boolean(address),
  });

  const header = (
    <div>
      <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
        <Cpu className="h-7 w-7 text-violet-400" />
        Shared GPU studio
      </h1>
      <p className="text-muted-foreground text-sm mt-2">
        Pick a model and another member&apos;s graphics card makes it. You pay only for results that
        arrive. The GPU&apos;s owner can see your prompt and the result, so don&apos;t use it for
        anything private.
      </p>
    </div>
  );

  if (!address) {
    return (
      <Page>
        {header}
        <p className="text-sm text-muted-foreground">
          Shared GPUs are invite-only while they are in trial. Sign in to see whether you can order.
        </p>
        <WalletConnectButton size="sm" />
      </Page>
    );
  }
  if (models.data && !models.data.enabled) {
    return (
      <Page>
        {header}
        <p className="text-sm text-muted-foreground">Shared GPUs are not available yet.</p>
      </Page>
    );
  }

  return (
    <Page>
      {header}
      {sharing.data && (
        <p className="text-sm">
          Balance: <strong>{usd(sharing.data.wallet.availableMicros)}</strong>{' '}
          <Link to="/compute" className="underline text-muted-foreground">
            Add balance
          </Link>
        </p>
      )}
      {models.isError && (
        <p className="text-sm text-destructive">Could not load the models. Try refreshing.</p>
      )}
      {models.data && <OrderForm models={models.data.models} />}
      <Orders />
    </Page>
  );
}

const Page = ({ children }: { children: React.ReactNode }) => (
  <div className="container mx-auto max-w-3xl px-4 py-10 space-y-8">{children}</div>
);

function OrderForm({ models }: { models: Model[] }) {
  const queryClient = useQueryClient();
  const kinds = KINDS.filter((k) => models.some((m) => m.kind === k.kind));
  const [kind, setKind] = useState<Kind>(kinds[0]?.kind ?? 'video');
  const choices = models.filter((m) => m.kind === kind);
  const [picked, setPicked] = useState<string | null>(null);
  const model = choices.find((m) => m.id === picked) ?? choices.find((m) => m.online) ?? choices[0];

  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState('16:9');
  const [upscale, setUpscale] = useState(false);
  const [resolution, setResolution] = useState<'480p' | '720p'>('480p');
  const [lyrics, setLyrics] = useState('');
  const [seconds, setSeconds] = useState(60);
  const [bpm, setBpm] = useState(100);

  const order = useMutation({
    mutationFn: () => {
      if (!model) throw new Error('Pick a model');
      const base = { prompt: prompt.trim() };
      if (model.kind === 'image') {
        return trpcClient.gpu.orderShared.mutate({
          ...base,
          kind: 'image',
          modelId: model.id as 'flux2-klein-4b',
          aspectRatio: aspectRatio as '1:1',
          upscale,
        });
      }
      if (model.kind === 'music') {
        return trpcClient.gpu.orderShared.mutate({
          ...base,
          kind: 'music',
          modelId: 'ace-step-1.5',
          lyrics: lyrics.trim() || undefined,
          seconds,
          bpm,
        });
      }
      return trpcClient.gpu.orderShared.mutate({
        ...base,
        kind: 'video',
        modelId: model.id as 'wan22-5b-fast-t2v',
        aspectRatio: (['16:9', '9:16', '1:1'].includes(aspectRatio)
          ? aspectRatio
          : '16:9') as '1:1',
        resolution: model.id === 'wan21-1.3b-t2v' ? '480p' : resolution,
      });
    },
    onSuccess: (r) => {
      toast.success(`Ordered for ${usd(r.priceMicros)}. It appears below when it's ready.`);
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['gpu', 'sharing'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (!kinds.length) {
    return <p className="text-sm text-muted-foreground">No models are offered yet.</p>;
  }
  const aspects =
    kind === 'image' ? ['1:1', '16:9', '9:16', '4:3', '3:4'] : ['16:9', '9:16', '1:1'];

  return (
    <section className="space-y-5">
      <div className="flex gap-2" role="tablist" aria-label="What to make">
        {kinds.map(({ kind: k, label, Icon }) => (
          <Button
            key={k}
            role="tab"
            aria-selected={kind === k}
            variant={kind === k ? 'default' : 'outline'}
            onClick={() => {
              setKind(k);
              setPicked(null);
            }}
          >
            <Icon className="h-4 w-4 mr-1" />
            {label}
          </Button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Model">
        {choices.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={model?.id === m.id}
            onClick={() => setPicked(m.id)}
            className={`rounded-lg border p-4 text-left transition-colors ${
              model?.id === m.id ? 'border-violet-400 bg-violet-400/5' : 'border-border'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{m.label}</span>
              <span className="text-xs text-muted-foreground">from {usd(m.fromMicros)}</span>
            </div>
            <p className="text-sm text-muted-foreground mt-1">{m.blurb}</p>
            <p
              className={`text-xs mt-2 ${m.online ? 'text-emerald-500' : 'text-muted-foreground'}`}
            >
              {m.online ? 'A GPU is ready' : 'No GPU online for this right now'}
            </p>
          </button>
        ))}
      </div>

      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          order.mutate();
        }}
      >
        <label className="block space-y-1">
          <span className="text-sm font-medium">
            {kind === 'music' ? 'Style, mood and instruments' : 'Prompt'}
          </span>
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            maxLength={kind === 'music' ? 500 : 2000}
            rows={3}
            placeholder={
              kind === 'music'
                ? 'Cinematic orchestral, hopeful, strings and piano'
                : 'A lighthouse keeper climbs a spiral staircase in a storm'
            }
          />
        </label>

        {kind !== 'music' && (
          <div className="flex flex-wrap gap-4">
            <label className="space-y-1">
              <span className="text-sm font-medium">Shape</span>
              <select
                className={field}
                value={aspects.includes(aspectRatio) ? aspectRatio : aspects[0]}
                onChange={(e) => setAspectRatio(e.target.value)}
              >
                {aspects.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
            {kind === 'video' && model?.id !== 'wan21-1.3b-t2v' && (
              <label className="space-y-1">
                <span className="text-sm font-medium">Size</span>
                <select
                  className={field}
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value as '480p' | '720p')}
                >
                  <option>480p</option>
                  <option>720p</option>
                </select>
              </label>
            )}
            {kind === 'image' && (
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={upscale}
                  onChange={(e) => setUpscale(e.target.checked)}
                />
                Make it 4× bigger
              </label>
            )}
          </div>
        )}

        {kind === 'music' && (
          <>
            <label className="block space-y-1">
              <span className="text-sm font-medium">Lyrics (leave empty for an instrumental)</span>
              <Textarea
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                maxLength={3000}
                rows={4}
              />
            </label>
            <div className="flex flex-wrap gap-4">
              <label className="space-y-1">
                <span className="text-sm font-medium">Length</span>
                <select
                  className={field}
                  value={seconds}
                  onChange={(e) => setSeconds(Number(e.target.value))}
                >
                  {[30, 60, 120, 180, 240].map((s) => (
                    <option key={s} value={s}>
                      {s < 60 ? `${s} seconds` : `${s / 60} minute${s > 60 ? 's' : ''}`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-sm font-medium">Tempo (BPM)</span>
                <input
                  type="number"
                  className={field}
                  min={60}
                  max={180}
                  value={bpm}
                  onChange={(e) =>
                    setBpm(Math.min(180, Math.max(60, Number(e.target.value) || 100)))
                  }
                />
              </label>
            </div>
          </>
        )}

        <Button
          type="submit"
          disabled={order.isPending || prompt.trim().length < 3 || !model?.online}
        >
          {order.isPending
            ? 'Ordering…'
            : model?.online
              ? `Make it with ${model.label}`
              : 'No GPU online'}
        </Button>
      </form>
    </section>
  );
}

function Orders() {
  const queryClient = useQueryClient();
  const orders = useQuery({
    queryKey: ORDERS_KEY,
    queryFn: () => trpcClient.gpu.sharedOrders.query(),
    refetchInterval: (q) =>
      q.state.data?.some((o) => o.status === 'queued' || o.status === 'leased') ? 3_000 : 30_000,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => trpcClient.gpu.cancelSharedOrder.mutate({ id }),
    onSuccess: () => {
      toast.success('Cancelled. You were not charged.');
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['gpu', 'sharing'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (!orders.data?.length) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Your orders</h2>
      <ul className="space-y-4">
        {orders.data.map((o) => (
          <li key={o.id} className="rounded-lg border border-border p-4 space-y-3">
            <div className="flex items-start justify-between gap-3 text-sm">
              <div>
                <p className="font-medium">
                  {o.label} · {usd(o.priceMicros)}
                </p>
                <p className="text-muted-foreground line-clamp-2">{o.prompt}</p>
              </div>
              <OrderState order={o} onCancel={() => cancel.mutate(o.id)} busy={cancel.isPending} />
            </div>
            {o.status === 'completed' && o.resultUrl && <Result order={o} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function OrderState({
  order,
  onCancel,
  busy,
}: {
  order: Order;
  onCancel: () => void;
  busy: boolean;
}) {
  if (order.status === 'completed') return <span className="text-emerald-500 text-sm">Ready</span>;
  if (order.status === 'failed')
    return <span className="text-destructive text-sm">{order.error}</span>;
  if (order.status === 'cancelled')
    return <span className="text-muted-foreground text-sm">Cancelled</span>;
  return (
    <div className="flex items-center gap-2 shrink-0">
      <span className="text-sm text-muted-foreground">
        {order.status === 'queued' ? 'Waiting for a GPU' : `Making it… ${order.progress}%`}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={onCancel}
        aria-label="Cancel order"
      >
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}

function Result({ order }: { order: Order }) {
  const url = order.resultUrl!;
  return (
    <div className="space-y-2">
      {order.kind === 'image' && (
        <img
          src={url}
          alt={order.prompt}
          className="max-h-[480px] w-full rounded-md object-contain"
          loading="lazy"
        />
      )}
      {order.kind === 'video' && (
        <video src={url} controls className="max-h-[480px] w-full rounded-md" />
      )}
      {order.kind === 'music' && <audio src={url} controls className="w-full" />}
      <a href={url} download className="inline-flex items-center gap-1 text-sm underline">
        <Download className="h-4 w-4" /> Download
      </a>
    </div>
  );
}
