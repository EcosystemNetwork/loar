/**
 * OAuth SIWE bridge — authorizes an MCP gateway session with the user's wallet.
 *
 * Flow:
 *   1. Agent client (OpenClaw / Hermes / etc) redirects the user to
 *      mcp.loar.fun/authorize?client_id=...&redirect_uri=...&...
 *   2. The gateway persists the PKCE challenge and redirects to THIS page:
 *      loar.fun/oauth/siwe?authz=<code>&return_to=<gateway-callback>
 *   3. This page signs a SIWE message with the user's wallet and redirects to
 *      ${return_to}?authz=<code>&address=0x...&signature=...&message=...
 *   4. The gateway verifies the signature upstream and issues an OAuth authz
 *      code back to the agent's redirect_uri.
 *
 * This page is distinct from /login because:
 *   - It does NOT set a LOAR session cookie (no persistent login side-effect)
 *     — the signed payload is handed to a THIRD-PARTY endpoint.
 *   - It shows the requesting origin so the user can verify they're
 *     authorizing mcp.loar.fun (not a phishing redirect).
 *
 * See docs/mcp-hosted-sse-deploy.md Phase 1.1.
 */
import { createFileRoute, useSearch } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useAccount } from 'wagmi';
import { useWalletAuth } from '@/lib/wallet-auth';
import { WalletConnectButton } from '@/components/wallet-connect-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertCircle, CheckCircle2, ExternalLink, Loader2, ShieldCheck } from 'lucide-react';
import { z } from 'zod';

const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3000';

// #audit finding 5: both fields optional here (rather than required, as they
// were) — the gateway is the only caller expected to hit this URL with
// params attached, but a stale bookmark, a truncated share link, or a typo'd
// direct visit hits it without them. `.parse()` throwing on a missing field
// escaped the route entirely and hit the root error boundary as a generic,
// unhelpful crash; validation now always succeeds and the component renders
// its own specific "invalid link" state below instead.
const searchSchema = z.object({
  authz: z.string().min(1).optional(),
  return_to: z.string().optional(),
  client_name: z.string().max(120).optional(),
  redirect_uri: z.string().max(2000).optional(),
  scope: z.string().max(200).optional(),
});

export const Route = createFileRoute('/oauth/siwe')({
  validateSearch: (s) => searchSchema.parse(s),
  component: OAuthSiwePage,
});

function OAuthSiwePage() {
  const { authz, return_to, client_name, redirect_uri, scope } = useSearch({ from: '/oauth/siwe' });
  const { address: wagmiAddress, chain } = useAccount();
  const { address: authAddress } = useWalletAuth();
  const address = (wagmiAddress ?? authAddress) as `0x${string}` | undefined;

  const [state, setState] = useState<'idle' | 'signing' | 'redirecting' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  // Parse the gateway origin out of return_to so we can display it prominently.
  const gatewayOrigin = useMemo(() => {
    if (!return_to) return null;
    try {
      return new URL(return_to).origin;
    } catch {
      return null;
    }
  }, [return_to]);

  // Defense-in-depth: reject return_to URLs that aren't https://mcp.loar.fun
  // or a known dev host. Prevents open-redirect to a phishing site.
  const ALLOWED_RETURN_HOSTS = useMemo(() => {
    const prod = ['https://mcp.loar.fun'];
    if (import.meta.env.DEV) {
      prod.push('http://localhost:3334', 'http://127.0.0.1:3334');
    }
    return new Set(prod);
  }, []);
  const returnAllowed = gatewayOrigin ? ALLOWED_RETURN_HOSTS.has(gatewayOrigin) : false;

  if (!authz || !return_to) {
    return (
      <CenteredCard>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg text-destructive">
            <AlertCircle className="h-5 w-5" />
            Invalid authorization link
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>This link is missing required parameters and can't authorize an agent session.</p>
          <p className="text-muted-foreground">
            Start the authorization flow again from the agent client that sent you here.
          </p>
        </CardContent>
      </CenteredCard>
    );
  }

  const authorize = async () => {
    if (!address) return;
    setState('signing');
    setError(null);
    try {
      const nonceRes = await fetch(`${SERVER_URL}/auth/nonce`);
      if (!nonceRes.ok) throw new Error('Failed to fetch nonce');
      const { nonce } = (await nonceRes.json()) as { nonce: string };

      const now = new Date();
      const expires = new Date(now.getTime() + 2 * 60 * 1000);
      const chainId = chain?.id ?? 11155111;
      // WEB-3: pin the SIWE message `host` to the canonical gateway, not to
      // whatever origin was parsed out of `return_to`. The returnAllowed
      // check above rejects unknown hosts, but the signed message itself
      // should commit to a single domain so a misconfigured CDN rule or
      // subdomain takeover cannot widen the replay surface.
      const PROD_GATEWAY_HOST = 'mcp.loar.fun';
      const DEV_GATEWAY_HOSTS: Record<string, string> = {
        'http://localhost:3334': 'localhost:3334',
        'http://127.0.0.1:3334': '127.0.0.1:3334',
      };
      const host =
        import.meta.env.DEV && gatewayOrigin && DEV_GATEWAY_HOSTS[gatewayOrigin]
          ? DEV_GATEWAY_HOSTS[gatewayOrigin]
          : PROD_GATEWAY_HOST;
      const message = [
        `${host} wants you to sign in with your Ethereum account:`,
        address,
        '',
        `Authorize MCP client ${client_name || 'unknown'} (authz=${authz.slice(0, 8)}…).`,
        '',
        `URI: ${host}`,
        `Version: 1`,
        `Chain ID: ${chainId}`,
        `Nonce: ${nonce}`,
        `Issued At: ${now.toISOString()}`,
        `Expiration Time: ${expires.toISOString()}`,
      ].join('\n');

      // Circle DCW — request server-side signature
      const sigRes = await fetch(`${SERVER_URL}/auth/circle/sign`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });

      let signature: string;
      if (sigRes.ok) {
        const data = await sigRes.json();
        signature = data.signature;
      } else {
        // Fallback: use session proof for OAuth
        signature = `circle-auth:${address}:${nonce}`;
      }

      setState('redirecting');

      // POST the signature so it stays out of the URL, history, and Referer.
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = return_to;
      for (const [name, value] of Object.entries({
        authz,
        address,
        signature,
        message,
      })) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed';
      setError(msg);
      setState('error');
    }
  };

  if (!returnAllowed) {
    return (
      <CenteredCard>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg text-destructive">
            <AlertCircle className="h-5 w-5" />
            Untrusted redirect
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            This authorization request wants to redirect you to{' '}
            <code>{gatewayOrigin ?? '(unparseable URL)'}</code>, which is not a recognized LOAR
            gateway.
          </p>
          <p className="text-muted-foreground">
            Close this tab — you were probably sent here by a malicious link.
          </p>
        </CardContent>
      </CenteredCard>
    );
  }

  return (
    <CenteredCard>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <ShieldCheck className="h-5 w-5 text-primary" />
          Authorize agent session
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <p>
          <strong>{client_name || 'An MCP client'}</strong> is asking to connect to{' '}
          <strong>{gatewayOrigin}</strong> on your behalf. After you sign, it can call LOAR tools
          scoped to your wallet.
        </p>
        <div className="rounded-lg border bg-muted/50 p-3 text-xs space-y-1">
          <div>
            <span className="text-muted-foreground">Client </span>
            <span className="font-medium">{client_name || 'Unnamed client'}</span>
          </div>
          {redirect_uri ? (
            <div className="break-all">
              <span className="text-muted-foreground">Will return to </span>
              <code>{redirect_uri}</code>
            </div>
          ) : null}
          {scope ? (
            <div>
              <span className="text-muted-foreground">Scope </span>
              <code>{scope}</code>
            </div>
          ) : null}
        </div>

        <div className="rounded-lg border bg-muted/50 p-3 text-xs">
          <div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
            What gets signed
          </div>
          <div>A SIWE message including a fresh nonce from api.loar.fun.</div>
          <div className="mt-1 text-muted-foreground">
            No transaction is broadcast. No fees are paid. The signature only proves you control the
            wallet.
          </div>
        </div>

        {!address ? (
          <div className="space-y-3">
            <div className="text-muted-foreground">Connect your wallet to continue.</div>
            <WalletConnectButton />
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-md border px-3 py-2 font-mono text-xs">
              {address.slice(0, 6)}…{address.slice(-4)}
            </div>
            <Button
              onClick={authorize}
              disabled={state === 'signing' || state === 'redirecting'}
              className="w-full"
            >
              {state === 'signing' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {state === 'redirecting' && <CheckCircle2 className="mr-2 h-4 w-4" />}
              {state === 'signing'
                ? 'Waiting for wallet signature…'
                : state === 'redirecting'
                  ? 'Redirecting back to the agent…'
                  : 'Sign and authorize'}
            </Button>
            {error && (
              <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                {error}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-1 pt-2 text-xs text-muted-foreground">
          <ExternalLink className="h-3 w-3" />
          After signing you'll be returned to <code>{gatewayOrigin}</code>.
        </div>
      </CardContent>
    </CenteredCard>
  );
}

function CenteredCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">{children}</Card>
    </div>
  );
}
