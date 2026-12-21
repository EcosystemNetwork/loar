/**
 * /settings/gpu — connect your own graphics card and render LOAR clips on it.
 * The machine runs `loar gpu start`; see docs/own-gpu.md.
 */
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Cpu, Trash2 } from 'lucide-react';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ShareControls } from '@/components/gpu/ShareControls';
import { SharedGpuSection } from '@/components/gpu/SharedGpuSection';

export const Route = createFileRoute('/settings/gpu')({
  component: GpuSettingsPage,
});

const QUERY_KEY = ['gpu', 'list'];

function GpuSettingsPage() {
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

  if (!address) {
    return (
      <div className="container mx-auto max-w-2xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold">My GPU</h1>
        <p className="text-muted-foreground mt-2">Connect a wallet to add your GPU.</p>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-2xl px-4 py-10 space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
          <Cpu className="h-7 w-7 text-amber-400" />
          My GPU
        </h1>
        <p className="text-muted-foreground text-sm mt-2">
          Render video on your own graphics card with no API key and no per-clip cost. Only your
          clips run on it unless you turn on sharing. Finished clips upload to LOAR like any other.
        </p>
      </div>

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

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Connect a GPU</h2>
        <p className="text-sm text-muted-foreground">
          You need ComfyUI with the Wan 2.2 5B model and about 16 GB of video memory.
        </p>
        <div className="space-y-2 text-sm">
          <p>With ComfyUI running, enter this on that computer:</p>
          <pre className="rounded-md bg-muted p-4 overflow-x-auto">loar gpu start</pre>
          <p className="text-muted-foreground">
            Your browser opens. Click Allow, and the GPU appears here.
          </p>
        </div>
      </section>

      {sharing.data && <SharedGpuSection data={sharing.data} />}
    </div>
  );
}
