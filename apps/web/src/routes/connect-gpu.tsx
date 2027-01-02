/**
 * /connect-gpu?code=… — opened by `loar gpu start`. The signed-in user allows or
 * refuses the machine that opened it. See docs/own-gpu.md.
 */
import { createFileRoute, Link, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { CheckCircle2, Cpu, Loader2 } from 'lucide-react';
import { z } from 'zod';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { pageHead } from '@/lib/page-head';
import { AccountName } from '@/components/AccountName';

export const Route = createFileRoute('/connect-gpu')({
  head: () => pageHead('Connect your GPU', 'Connect a graphics card to your LOAR account.'),
  // A mangled link must reach the "not valid" message, not the error boundary.
  validateSearch: z.object({ code: z.string().optional().catch(undefined) }),
  component: ConnectGpuPage,
});

function ConnectGpuPage() {
  const { code = '' } = useSearch({ from: '/connect-gpu' });
  const { address, isAuthenticated, sessionReady } = useWalletAuth();

  const request = useQuery({
    queryKey: ['gpu', 'connect', code, address],
    queryFn: () => trpcClient.gpu.connectRequest.query({ code }),
    enabled: Boolean(code) && sessionReady,
    retry: false,
    staleTime: Infinity, // the request is gone once decided; don't refetch it
  });
  const decide = useMutation({
    mutationFn: (allow: boolean) => trpcClient.gpu.decideConnect.mutate({ code, allow }),
  });

  if (!code) {
    return (
      <Shell title="This link is not valid">
        <p>Start again on your computer to get a new link.</p>
      </Shell>
    );
  }
  if (sessionReady && !isAuthenticated) {
    return (
      <Shell title="Log in to connect your GPU">
        <p className="text-muted-foreground">You'll come straight back here.</p>
        <Button asChild className="w-full">
          <Link to="/login" search={{ redirect: `/connect-gpu?code=${encodeURIComponent(code)}` }}>
            Log in
          </Link>
        </Button>
      </Shell>
    );
  }
  if (decide.isSuccess) {
    return decide.variables ? (
      <Shell title="GPU connected" icon={<CheckCircle2 className="h-5 w-5 text-green-400" />}>
        <p>You can close this tab. Your computer takes it from here.</p>
        <Button asChild variant="outline" className="w-full">
          <Link to="/compute">See my GPUs</Link>
        </Button>
      </Shell>
    ) : (
      <Shell title="Request refused">
        <p>Nothing was connected. You can close this tab.</p>
      </Shell>
    );
  }
  if (request.isError) {
    return (
      <Shell title="Can't connect this GPU">
        <p role="alert">{request.error.message}</p>
      </Shell>
    );
  }
  if (!request.data) {
    return (
      <Shell title="Connect a GPU">
        <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading" />
      </Shell>
    );
  }

  return (
    <Shell title="Connect this GPU?">
      <dl className="rounded-lg border bg-muted/50 p-4 space-y-3">
        <div>
          <dt className="text-muted-foreground">Computer</dt>
          <dd className="font-medium break-words">{request.data.name}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Code</dt>
          <dd className="font-mono text-lg tracking-wider">{code.toUpperCase()}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Your account</dt>
          <dd className="font-medium break-words">
            <AccountName uid={address} />
          </dd>
        </div>
      </dl>
      <p>
        It will render your LOAR clips, so it can see their prompts and start frames. It can't spend
        your balance or change your account.
      </p>
      <p className="font-medium">
        Only allow this if you just started it yourself and your computer shows the same code. If
        someone sent you this link, refuse.
      </p>
      {decide.isError && (
        <p role="alert" className="text-destructive">
          {decide.error.message}
        </p>
      )}
      <div className="flex gap-3">
        <Button
          variant="outline"
          className="flex-1"
          disabled={decide.isPending}
          onClick={() => decide.mutate(false)}
        >
          Refuse
        </Button>
        <Button className="flex-1" disabled={decide.isPending} onClick={() => decide.mutate(true)}>
          Allow
        </Button>
      </div>
    </Shell>
  );
}

function Shell({
  title,
  icon = <Cpu className="h-5 w-5 text-violet-400" />,
  children,
}: {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="container mx-auto max-w-md px-4 py-16">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            {icon}
            {title}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">{children}</CardContent>
      </Card>
    </div>
  );
}
