/**
 * Every video you asked for, newest first: finished, still rendering, failed
 * or cancelled. Read from the server, so it survives a refresh, another
 * browser and a page closed mid-render.
 */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Cpu, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { resolveIpfsUrlPreferred } from '@/utils/ipfs-url';

const PAGE = 20;
const MAX = 100; // the server's own limit
const ACTIVE = new Set(['queued', 'running', 'pending', 'processing']);
const STATUS: Record<string, { label: string; className: string }> = {
  completed: { label: 'Ready', className: 'text-emerald-500' },
  failed: { label: 'Failed', className: 'text-destructive' },
  cancelled: { label: 'Cancelled', className: 'text-muted-foreground' },
  queued: { label: 'Waiting', className: 'text-violet-500' },
};

const modelOf = (g: any) => String(g.finalModelId ?? g.model ?? '');
const onOwnGpu = (g: any) => modelOf(g).startsWith('comfy-');

function when(value: any): string {
  // Firestore timestamps arrive as plain objects.
  const date = new Date(value?._seconds ? value._seconds * 1000 : (value ?? NaN));
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function took(ms: unknown): string {
  if (typeof ms !== 'number' || ms <= 0) return '';
  return ms < 60_000 ? `${Math.round(ms / 1000)} sec` : `${Math.round(ms / 60_000)} min`;
}

export function GenerationHistory({ ownGpuOnly = false }: { ownGpuOnly?: boolean }) {
  const { address, isAuthenticated } = useWalletAuth();
  const [shown, setShown] = useState(PAGE);
  const history = useQuery({
    queryKey: ['generation-history', address],
    queryFn: () => trpcClient.generation.history.query({ limit: MAX }) as Promise<any[]>,
    enabled: Boolean(address) && isAuthenticated,
    refetchInterval: (q) => (q.state.data?.some((g) => ACTIVE.has(g.status)) ? 5_000 : 30_000),
  });

  if (history.isError && !history.data) {
    return <p className="text-sm text-destructive">Could not load your history. Try refreshing.</p>;
  }
  if (!history.data) return <p className="text-sm text-muted-foreground">Loading your history…</p>;

  const items = ownGpuOnly ? history.data.filter(onOwnGpu) : history.data;
  if (!items.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {ownGpuOnly
          ? 'No clips from your GPU on this account yet.'
          : 'No videos generated on this account yet.'}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {items.slice(0, shown).map((g) => (
          <HistoryItem key={g.id} g={g} />
        ))}
      </ul>
      {items.length > shown && (
        <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE)}>
          Show more
        </Button>
      )}
    </div>
  );
}

function HistoryItem({ g }: { g: any }) {
  const raw = g.permanentVideoUrl || g.videoUrl;
  const url = g.status === 'completed' && raw ? resolveIpfsUrlPreferred(raw) : null;
  const [broken, setBroken] = useState(false);
  const status = STATUS[g.status] ?? {
    label: typeof g.progress === 'number' ? `Rendering ${Math.round(g.progress)}%` : 'Rendering',
    className: 'text-violet-500',
  };
  const details = [
    when(g.createdAt),
    onOwnGpu(g) ? 'My GPU' : modelOf(g).startsWith('shared-') ? 'Shared GPU' : modelOf(g),
    g.status === 'completed' && took(g.latencyMs),
  ].filter(Boolean);

  return (
    <li className="rounded-lg border border-border p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 text-sm">
        <div className="min-w-0">
          <p className="font-medium line-clamp-2">{g.originalPrompt || g.prompt || 'Untitled'}</p>
          <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
            {onOwnGpu(g) && <Cpu className="h-3 w-3" aria-hidden />}
            {details.join(' · ')}
          </p>
          {g.status === 'failed' && g.failureReason && (
            <p className="mt-1 text-xs text-destructive break-words">{g.failureReason}</p>
          )}
        </div>
        <span className={`shrink-0 ${status.className}`}>{status.label}</span>
      </div>
      {url && !broken && (
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          onError={() => setBroken(true)}
          className="max-h-[360px] w-full rounded-md bg-black object-contain"
        />
      )}
      {url && broken && (
        <p className="text-sm text-destructive">This clip&apos;s file could not be loaded.</p>
      )}
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <Download className="h-3 w-3" aria-hidden />
          Open file
        </a>
      )}
    </li>
  );
}
