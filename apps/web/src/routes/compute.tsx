/**
 * /compute — download LOAR GPU and render LOAR clips on your own graphics card.
 * The desktop app (apps/gpu-desktop) or `loar gpu start` connects the machine;
 * see docs/own-gpu.md. /settings/gpu redirects here.
 */
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Cpu, Download, Trash2 } from 'lucide-react';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { WalletConnectButton } from '@/components/wallet-connect-button';
import { GenerationHistory } from '@/components/GenerationHistory';
import { ShareControls } from '@/components/gpu/ShareControls';
import { SharedGpuSection } from '@/components/gpu/SharedGpuSection';
import { GPU_APP_VERSION, GPU_WINDOWS_URL, gpuAppUpdate } from '@/lib/gpu-download';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/compute')({
  head: () =>
    pageHead(
      'Compute',
      'Render LOAR clips on your own NVIDIA graphics card with no per-clip cost.'
    ),
  component: ComputePage,
});

const QUERY_KEY = ['gpu', 'list'];

function ComputePage() {
  const { address } = useWalletAuth();
  const queryClient = useQueryClient();

  const gpus = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => trpcClient.gpu.list.query(),
    enabled: Boolean(address),
    refetchInterval: 15_000,
  });
  const remove = useMutation({
    mutationFn: (agentId: string) => trpcClient.gpu.remove.mutate({ agentId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
    onError: (err: Error) => toast.error(err.message),
  });

  const sharing = useQuery({
    queryKey: ['gpu', 'sharing'],
    queryFn: () => trpcClient.gpu.sharing.query(),
    enabled: Boolean(address),
    refetchInterval: 15_000,
  });
  const canShare = Boolean(sharing.data?.enabled && sharing.data.host?.status === 'approved');

  const header = (
    <div>
      <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
        <Cpu className="h-7 w-7 text-violet-400" />
        Compute
      </h1>
      <p className="text-muted-foreground text-sm mt-2">
        Render video on your own graphics card with no API key and no per-clip cost. Only your clips
        run on it unless you turn on sharing. Finished clips upload to LOAR like any other.
      </p>
    </div>
  );

  if (!address) {
    return (
      <div className="container mx-auto max-w-2xl px-4 py-10 space-y-8">
        {header}
        <DownloadCard />
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <WalletConnectButton size="sm" />
          <span>to see your GPUs here.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-2xl px-4 py-10 space-y-8">
      {header}
      <DownloadCard />

      <section className="space-y-3">
        {gpus.isError && (
          <p className="text-sm text-destructive">Could not load your GPUs. Try refreshing.</p>
        )}
        {gpus.data?.length === 0 && (
          <p className="text-sm text-muted-foreground">No GPU connected yet.</p>
        )}
        {gpus.data?.map((gpu) => (
          <Card key={gpu.id}>
            <CardContent className="pt-6">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-medium truncate">{gpu.name}</p>
                  <p className="text-sm text-muted-foreground truncate">
                    {gpu.gpuName ?? 'Not started yet'}
                    {gpu.vramMb ? ` · ${Math.round(gpu.vramMb / 1024)} GB` : ''}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    <span className={gpu.online ? 'text-green-400' : undefined}>
                      {gpu.online ? 'Online' : 'Offline'}
                    </span>
                    {` · ${gpu.completedJobs} ${gpu.completedJobs === 1 ? 'clip' : 'clips'}`}
                    {gpu.lastRender
                      ? ` · last: ${(gpu.lastRender.length / 24).toFixed(1)}s at ${gpu.lastRender.width}×${gpu.lastRender.height} in ${Math.round(gpu.lastRender.renderMs / 1000)}s`
                      : ''}
                  </p>
                  <UpdateNote version={gpu.version} />
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${gpu.name}`}
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm(`Remove ${gpu.name}? It will stop receiving clips.`)) {
                      remove.mutate(gpu.id);
                    }
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <ShareControls gpu={gpu} canShare={canShare} />
            </CardContent>
          </Card>
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Your GPU clips</h2>
        <GenerationHistory ownGpuOnly />
      </section>

      <section className="space-y-2 text-sm">
        <h2 className="text-lg font-semibold">Already run ComfyUI?</h2>
        <p className="text-muted-foreground">
          Skip the app: with ComfyUI and the Wan 2.2 5B model running, enter this on that computer.
          Your browser opens; click Allow.
        </p>
        <pre className="rounded-md bg-muted p-4 overflow-x-auto">loar gpu start</pre>
      </section>

      {sharing.data && <SharedGpuSection data={sharing.data} />}
    </div>
  );
}

function DownloadCard() {
  return (
    <Card>
      <CardContent className="pt-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-semibold">
              LOAR GPU for Windows{' '}
              <span className="ml-1 rounded bg-violet-500/15 px-1.5 py-0.5 text-xs text-violet-400">
                Beta
              </span>
            </p>
            <p className="text-sm text-muted-foreground">
              Version {GPU_APP_VERSION} · NVIDIA card with 8 GB of video memory (16 GB for video)
            </p>
          </div>
          <Button asChild>
            <a href={GPU_WINDOWS_URL} rel="noopener">
              <Download className="h-4 w-4" />
              Download for Windows
            </a>
          </Button>
        </div>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            Open the installer. Windows may warn that it is from an unknown publisher: choose More
            info, then Run anyway.
          </li>
          <li>
            The app installs its engine and the models your card can run (up to about 28 GB) and
            tests your card.
          </li>
          <li>Your browser opens. Click Allow, and the GPU appears on this page.</li>
        </ol>
        <p className="text-xs text-muted-foreground">
          It pauses whenever you use the computer. Mac and Linux versions are coming.
        </p>
      </CardContent>
    </Card>
  );
}

/** Tells people on an old LOAR GPU app to install the new one, once; it updates itself after. */
function UpdateNote({ version }: { version: string | null }) {
  const update = gpuAppUpdate(version);
  if (!update) return null;
  return (
    <p className="text-sm text-violet-400">
      {update === 'needed'
        ? `A new LOAR GPU app (${GPU_APP_VERSION}) is out. It installs itself when you're away, or press Check for updates in the app.`
        : `If this runs the LOAR GPU app, install version ${GPU_APP_VERSION} once over the top. After that it updates itself. Your models and connection are kept.`}{' '}
      <a href={GPU_WINDOWS_URL} rel="noopener" className="underline">
        Download {GPU_APP_VERSION}
      </a>
    </p>
  );
}
