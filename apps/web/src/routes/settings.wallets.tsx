/**
 * /settings/wallets — Show the user's LOAR EVM wallet.
 *
 * Every authenticated user has a Circle DCW EVM wallet (their primary session
 * identity). No external wallet adapter or sign-link flow is required.
 */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Loader2, ExternalLink, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { copyText } from '@/lib/clipboard';

export const Route = createFileRoute('/settings/wallets')({
  // Signed-out visitors go to sign-in, as /dashboard does, instead of an
  // empty page that fires 401 queries.
  beforeLoad: ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/settings/wallets' } });
    }
  },
  component: WalletSettingsPage,
});

const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? 'http://localhost:3000';

interface SessionInfo {
  authenticated: boolean;
  address?: string;
  chainNamespace?: 'eip155';
}

function explorerEvm(addr: string): string {
  return `https://sepolia.etherscan.io/address/${addr}`;
}

function WalletSettingsPage() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const resp = await fetch(`${SERVER_URL}/auth/me`, { credentials: 'include' });
        const data = (await resp.json()) as SessionInfo;
        if (!cancelled) setSession(data);
      } catch {
        if (!cancelled) setSession(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const isAuthed = !!session?.authenticated;
  const evmAddress = session?.chainNamespace === 'eip155' ? session.address : undefined;

  if (loading) {
    return (
      <div className="container mx-auto max-w-2xl py-8">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAuthed) {
    return (
      <div className="container mx-auto max-w-2xl py-8">
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            Sign in to view your wallets.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-2xl space-y-6 py-8">
      <div>
        <h1 className="text-2xl font-semibold">Wallets</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          One LOAR identity on Ethereum. Your wallet is provisioned automatically and signed
          server-side via Circle's KMS — no browser extension required.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">EVM</CardTitle>
          <Badge variant="outline">Primary</Badge>
        </CardHeader>
        <CardContent>
          {evmAddress ? (
            <div className="space-y-2">
              <p className="select-all break-all rounded-md bg-muted/50 px-3 py-2 font-mono text-sm">
                {evmAddress}
              </p>
              <div className="flex items-center gap-3 text-sm">
                <button
                  type="button"
                  onClick={async () => {
                    if (await copyText(evmAddress)) toast.success('Address copied');
                    else toast.error('Copy blocked by the browser — select the address above');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 hover:bg-muted"
                >
                  <Copy className="h-3.5 w-3.5" /> Copy address
                </button>
                <a
                  href={explorerEvm(evmAddress)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
                >
                  View on explorer <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          ) : (
            <span className="text-sm text-muted-foreground">No EVM wallet on this session.</span>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
