/** Dashboard summary: is my GPU running? Renders nothing until one is connected. */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Cpu } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { useWalletAuth } from '@/lib/wallet-auth';
import { GPU_WINDOWS_URL, gpuAppUpdate } from '@/lib/gpu-download';
import { trpcClient } from '@/utils/trpc';

type Gpu = Awaited<ReturnType<typeof trpcClient.gpu.list.query>>[number];

function statusOf(gpu: Gpu, stale: boolean) {
  // A failed refresh keeps the old answer in cache; do not present it as current.
  if (stale) return { label: "Can't check right now", dot: 'bg-violet-400' };
  if (gpu.online) return { label: 'Running', dot: 'bg-green-500' };
  if (!gpu.lastSeenAt) return { label: 'Not started yet', dot: 'bg-muted-foreground' };
  const seen = new Date(gpu.lastSeenAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return { label: `Not running · last seen ${seen}`, dot: 'bg-muted-foreground' };
}

export function GpuStatus() {
  const { address, isAuthenticated } = useWalletAuth();
  const gpus = useQuery({
    queryKey: ['gpu', 'list'],
    queryFn: () => trpcClient.gpu.list.query(),
    enabled: Boolean(address) && isAuthenticated,
    refetchInterval: 15_000,
  });
  if (!gpus.data?.length) return null;

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Cpu className="h-5 w-5 text-violet-400" />
          My GPU
        </h2>
        <Link to="/compute" className="text-sm text-muted-foreground hover:text-foreground">
          Manage
        </Link>
      </div>
      <Card>
        <CardContent className="p-4 space-y-3">
          {gpus.data.map((gpu) => {
            const status = statusOf(gpu, gpus.isError);
            return (
              <div key={gpu.id} className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{gpu.name}</p>
                  {gpu.gpuName && (
                    <p className="text-xs text-muted-foreground truncate">{gpu.gpuName}</p>
                  )}
                  {gpuAppUpdate(gpu.version) === 'needed' && (
                    <a
                      href={GPU_WINDOWS_URL}
                      rel="noopener"
                      className="text-xs text-violet-400 underline"
                    >
                      Update the LOAR GPU app
                    </a>
                  )}
                </div>
                <p className="flex items-center gap-2 text-sm text-right">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${status.dot}`} aria-hidden />
                  {status.label}
                </p>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </section>
  );
}
