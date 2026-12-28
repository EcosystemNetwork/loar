/**
 * /oauth/connect: approve an AI agent that wants to use LOAR through the hosted
 * MCP gateway.
 *
 *   1. The agent sends the person to mcp.loar.fun/authorize, which stores the
 *      request and redirects here with ?authz=<code>&return_to=<callback>.
 *   2. This page loads the stored request from the gateway and shows it.
 *   3. On approval the API issues a two-minute, single-use grant tied to that
 *      exact request, and the browser goes back to the gateway with it.
 *
 * Only a LOAR gateway can receive the grant; any other return_to is refused.
 */
import { useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { mcpConsentHash, trustedGatewayCallback } from '@/lib/mcp-consent';
import { useWalletAuth } from '@/lib/wallet-auth';

const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3000';

export const Route = createFileRoute('/oauth/connect')({
  validateSearch: (search: Record<string, unknown>): { authz?: string; return_to?: string } => ({
    ...(typeof search.authz === 'string' && { authz: search.authz }),
    ...(typeof search.return_to === 'string' && { return_to: search.return_to }),
  }),
  component: ConnectAgentPage,
});

interface PendingRequest {
  clientName: string;
  redirectUri: string;
  scope: string;
}

function ConnectAgentPage() {
  const { authz, return_to } = Route.useSearch();
  const { isAuthenticated, isAuthenticating } = useWalletAuth();
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const callback = trustedGatewayCallback(return_to, import.meta.env.DEV);

  const pending = useQuery({
    queryKey: ['mcp-pending-authorization', callback?.origin, authz],
    enabled: Boolean(authz && callback),
    retry: false,
    staleTime: Infinity,
    queryFn: async (): Promise<PendingRequest> => {
      const res = await fetch(
        `${callback!.origin}/pending-authorization?authz=${encodeURIComponent(authz!)}`
      );
      if (!res.ok) throw new Error('This request is unknown or has expired.');
      const body = (await res.json()) as Partial<PendingRequest>;
      if (!body.clientName || !body.redirectUri || !body.scope) {
        throw new Error('The gateway returned an incomplete request.');
      }
      return { clientName: body.clientName, redirectUri: body.redirectUri, scope: body.scope };
    },
  });

  if (!authz || !return_to) {
    return (
      <Problem title="Invalid link">
        This link is incomplete. Start connecting again from your agent.
      </Problem>
    );
  }
  if (!callback) {
    return (
      <Problem title="Untrusted link">
        This link would send your approval somewhere other than LOAR. Close this tab: it may be
        malicious.
      </Problem>
    );
  }
  if (pending.error) {
    return (
      <Problem title="Request unavailable">
        {pending.error.message} Start connecting again from your agent.
      </Problem>
    );
  }
  if (!pending.data || isAuthenticating) {
    return (
      <Shell>
        <CardContent className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading request…
        </CardContent>
      </Shell>
    );
  }

  const request = pending.data;

  const approve = async () => {
    setApproving(true);
    setError(null);
    try {
      const res = await fetch(`${SERVER_URL}/auth/mcp-consent`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ consent: await mcpConsentHash({ authz, ...request }) }),
      });
      if (res.status === 401) throw new Error('Your session has ended. Sign in again.');
      if (!res.ok) throw new Error('Could not approve this request. Try again.');
      const { grant } = (await res.json()) as { grant: string };
      // A plain navigation: the page's form-action policy would block a form
      // post here and the redirect back to the agent after it.
      callback.searchParams.set('authz', authz);
      callback.searchParams.set('grant', grant);
      window.location.replace(callback.toString());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not approve this request.');
      setApproving(false);
    }
  };

  return (
    <Shell>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <ShieldCheck className="h-5 w-5 text-primary" /> Connect an agent
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <p>
          <strong>{request.clientName}</strong> wants to use LOAR as you. It will be able to use
          LOAR tools on your account, and generating media spends your credits.
        </p>
        <dl className="space-y-1 rounded-lg border bg-muted/50 p-3 text-xs">
          <div className="break-all">
            <dt className="inline text-muted-foreground">Returns to </dt>
            <dd className="inline font-mono">{request.redirectUri}</dd>
          </div>
          <div>
            <dt className="inline text-muted-foreground">Access </dt>
            <dd className="inline font-mono">{request.scope}</dd>
          </div>
        </dl>
        <p className="text-muted-foreground">
          Only approve this if you just started it from your agent.
        </p>
        {isAuthenticated ? (
          <Button onClick={approve} disabled={approving} className="w-full">
            {approving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {approving ? 'Connecting…' : 'Approve'}
          </Button>
        ) : (
          <Button asChild className="w-full">
            <Link
              to="/login"
              search={{
                redirect: `/oauth/connect?${new URLSearchParams({ authz, return_to })}`,
              }}
            >
              Sign in to continue
            </Link>
          </Button>
        )}
        {error && (
          <p role="alert" className="flex items-start gap-2 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </p>
        )}
      </CardContent>
    </Shell>
  );
}

function Problem({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Shell>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg text-destructive">
          <AlertCircle className="h-5 w-5" /> {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="text-sm">{children}</CardContent>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">{children}</Card>
    </div>
  );
}
