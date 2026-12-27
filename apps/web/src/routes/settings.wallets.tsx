/**
 * /settings/wallets — every wallet on the account (EVM, Solana and any swap
 * wallets), the tokens and NFTs each one holds, and wallet preferences.
 */
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { Copy, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useCircleSolanaAddress } from '@/hooks/useCircleSolanaAddress';
import { copyText } from '@/lib/clipboard';
import { useWalletAuth } from '@/lib/wallet-auth';
import { explorerUrl, formatAmount, isZero, NETWORKS } from '@/lib/wallet-assets';
import { useWeb3Mode } from '@/lib/web3-mode';
import { trpcClient } from '@/utils/trpc';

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

type Overview = Awaited<ReturnType<typeof trpcClient.portfolio.wallets.query>>;
type WalletEntry = Overview['wallets'][number];

const HIDE_ZERO_KEY = 'loar:wallets:hide-zero';

const ROLE_TITLES: Record<WalletEntry['role'], string> = {
  primary: 'EVM wallet',
  solana: 'Solana wallet',
  swap: 'Swap wallet',
};

function readHideZero(): boolean {
  try {
    return localStorage.getItem(HIDE_ZERO_KEY) === 'true';
  } catch {
    return false;
  }
}

function WalletSettingsPage() {
  const [hideZero, setHideZero] = useState(readHideZero);
  const overview = useQuery({
    queryKey: ['wallet-overview'],
    queryFn: () => trpcClient.portfolio.wallets.query(),
    staleTime: 30_000,
  });
  const claimable = useQuery({
    queryKey: ['wallet-claimable'],
    queryFn: () => trpcClient.revenue.getOnchainBalances.query(),
    staleTime: 30_000,
  });
  const refreshing = overview.isFetching || claimable.isFetching;

  const changeHideZero = (next: boolean) => {
    setHideZero(next);
    try {
      localStorage.setItem(HIDE_ZERO_KEY, String(next));
    } catch {
      /* private mode: applies until the page is closed */
    }
  };

  return (
    <div className="container mx-auto max-w-3xl space-y-6 px-4 py-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Wallets</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            The wallets on your account and what they hold.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={refreshing}
          onClick={() => {
            void overview.refetch();
            void claimable.refetch();
          }}
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      {overview.isLoading && (
        <Loader2
          className="mx-auto h-6 w-6 animate-spin text-muted-foreground"
          aria-label="Loading wallets"
        />
      )}

      {overview.isError && !overview.data && <AddressesOnly />}

      {overview.data?.wallets.map((wallet) => (
        <WalletCard
          key={`${wallet.network}:${wallet.address}`}
          wallet={wallet}
          hideZero={hideZero}
          claimable={
            wallet.role === 'primary' && claimable.data?.supported ? claimable.data : undefined
          }
          claimableFailed={wallet.role === 'primary' && claimable.isError}
        />
      ))}
      {overview.data?.solanaUnavailable && (
        <Notice>Your Solana wallet couldn't be loaded. Refresh to try again.</Notice>
      )}
      {overview.data?.swapUnavailable && (
        <Notice>We couldn't check for swap wallets. Refresh to try again.</Notice>
      )}

      <WalletSettings hideZero={hideZero} onHideZeroChange={changeHideZero} />
    </div>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="rounded-md border border-border px-4 py-3 text-sm">
      {children}
    </p>
  );
}

/** Balances failed to load, but the session still knows the addresses. */
function AddressesOnly() {
  const { address, solanaAddress } = useWalletAuth();
  const { address: fetchedSolana } = useCircleSolanaAddress(!solanaAddress);
  const solana = solanaAddress ?? fetchedSolana;
  return (
    <>
      <Notice>Balances couldn't be loaded. Refresh to try again.</Notice>
      {[
        { title: 'EVM wallet', value: address },
        { title: 'Solana wallet', value: solana },
      ].map(
        ({ title, value }) =>
          value && (
            <Card key={title}>
              <CardHeader>
                <CardTitle className="text-base">{title}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <Address value={value} />
                <CopyButton value={value} />
              </CardContent>
            </Card>
          )
      )}
    </>
  );
}

function Address({ value }: { value: string }) {
  return (
    <p className="select-all break-all rounded-md bg-muted/50 px-3 py-2 font-mono text-sm">
      {value}
    </p>
  );
}

function CopyButton({ value }: { value: string }) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={async () => {
        if (await copyText(value)) toast.success('Address copied');
        else toast.error('Copy blocked by the browser. Select the address above.');
      }}
    >
      <Copy className="h-3.5 w-3.5" /> Copy address
    </Button>
  );
}

function WalletCard({
  wallet,
  hideZero,
  claimable,
  claimableFailed,
}: {
  wallet: WalletEntry;
  hideZero: boolean;
  claimable?: { claimableEth: string; pendingWithdrawalsEth: string; claimableLoar: string };
  claimableFailed: boolean;
}) {
  const network = NETWORKS[wallet.network];
  const tokens = wallet.tokens.items.filter((t) => !hideZero || !isZero(t.amount));
  const claims = claimable
    ? [
        { label: 'Earnings', amount: claimable.claimableEth, symbol: 'ETH' },
        { label: 'Held payouts', amount: claimable.pendingWithdrawalsEth, symbol: 'ETH' },
        { label: 'Earnings', amount: claimable.claimableLoar, symbol: 'LOAR' },
      ].filter((c) => !isZero(c.amount))
    : [];

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{ROLE_TITLES[wallet.role]}</CardTitle>
        <div className="flex gap-2">
          {wallet.role === 'primary' && <Badge>Sign-in</Badge>}
          <Badge variant="outline">{network.label}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-3">
          <Address value={wallet.address} />
          <div className="flex flex-wrap items-center gap-3">
            <CopyButton value={wallet.address} />
            <a
              href={explorerUrl(wallet.network, wallet.address)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
            >
              View on explorer <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <p className="text-xs text-muted-foreground">
            {wallet.role === 'swap' &&
              'Created for your swaps, separate from your sign-in wallet. '}
            {network.testnet && 'Testnet assets have no cash value. '}
            {wallet.managed
              ? 'LOAR manages the signing key through Circle, so it has no seed phrase to export.'
              : 'You hold the key to this wallet.'}
          </p>
        </div>

        <AssetSection title="Tokens" list={wallet.tokens} shown={tokens.length} empty="No tokens">
          {tokens.map((t, i) => (
            <AssetRow
              key={`${t.address ?? t.symbol}:${i}`}
              name={t.name}
              detail={t.address}
              amount={`${formatAmount(t.amount)} ${t.symbol}`}
            />
          ))}
        </AssetSection>

        {wallet.nfts ? (
          <AssetSection
            title="NFTs"
            list={wallet.nfts}
            shown={wallet.nfts.items.length}
            empty="No NFTs"
          >
            {wallet.nfts.items.map((n, i) => (
              <AssetRow
                key={`${n.contract}:${n.tokenId}:${i}`}
                name={n.tokenId ? `${n.name} #${n.tokenId}` : n.name}
                detail={n.contract}
                amount={`×${formatAmount(n.amount)}`}
              />
            ))}
          </AssetSection>
        ) : (
          <p className="text-sm text-muted-foreground">
            Only ETH and LOAR are listed for external wallets. Use the explorer to see everything.
          </p>
        )}

        {claims.length > 0 && (
          <section>
            <h3 className="mb-1 text-sm font-medium">Not yet claimed</h3>
            <ul className="divide-y divide-border/60">
              {claims.map((c) => (
                <AssetRow
                  key={`${c.label}:${c.symbol}`}
                  name={c.label}
                  detail={null}
                  amount={`${formatAmount(c.amount)} ${c.symbol}`}
                />
              ))}
            </ul>
          </section>
        )}
        {claimableFailed && (
          <p className="text-sm text-muted-foreground">Unclaimed earnings couldn't be checked.</p>
        )}
      </CardContent>
    </Card>
  );
}

function AssetSection({
  title,
  list,
  shown,
  empty,
  children,
}: {
  title: string;
  list: { items: unknown[]; error: boolean; truncated: boolean };
  shown: number;
  empty: string;
  children: ReactNode;
}) {
  const hidden = list.items.length - shown;
  return (
    <section>
      <h3 className="mb-1 text-sm font-medium">{title}</h3>
      {list.error ? (
        <p className="text-sm text-muted-foreground">
          {title} couldn't be loaded. Refresh to try again.
        </p>
      ) : shown > 0 ? (
        <ul className="divide-y divide-border/60">{children}</ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {hidden > 0 ? `${hidden} with a zero balance hidden` : empty}
        </p>
      )}
      {list.truncated && (
        <p className="mt-1 text-xs text-muted-foreground">
          Showing the first {list.items.length}. Use the explorer to see the rest.
        </p>
      )}
    </section>
  );
}

function AssetRow({
  name,
  detail,
  amount,
}: {
  name: string;
  detail: string | null;
  amount: string;
}) {
  return (
    <li className="flex items-center justify-between gap-4 py-2 text-sm">
      <div className="min-w-0">
        <p className="truncate">{name}</p>
        {detail && (
          <p className="truncate font-mono text-xs text-muted-foreground" title={detail}>
            {detail.slice(0, 6)}…{detail.slice(-4)}
          </p>
        )}
      </div>
      <span className="max-w-[60%] break-words text-right tabular-nums">{amount}</span>
    </li>
  );
}

function WalletSettings({
  hideZero,
  onHideZeroChange,
}: {
  hideZero: boolean;
  onHideZeroChange: (next: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { web3Mode, setWeb3Mode, isLoading } = useWeb3Mode();
  // Same key as Web3ModeProvider, so this reuses its request.
  const profile = useQuery({
    queryKey: ['my-profile'],
    queryFn: () => trpcClient.profiles.me.query(),
  });
  const visibility = useMutation({
    mutationFn: (isPublic: boolean) =>
      trpcClient.profiles.setVisibility.mutate({ visibility: isPublic ? 'public' : 'private' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['my-profile'] }),
    onError: () => toast.error("Profile visibility wasn't changed. Try again."),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Settings</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <SettingToggle
          label="Hide zero balances"
          description="Leave empty tokens out of the lists above, on this browser."
          checked={hideZero}
          onChange={onHideZeroChange}
        />
        <SettingToggle
          label="Show on-chain details"
          description="Show token balances, networks and explorer links across LOAR."
          checked={web3Mode}
          disabled={isLoading}
          onChange={setWeb3Mode}
        />
        <SettingToggle
          label="Public profile"
          description="Let anyone see your full profile. When off, only your name and picture show."
          checked={profile.data?.visibility !== 'private'}
          disabled={!profile.isSuccess || visibility.isPending}
          onChange={(next) => visibility.mutate(next)}
        />
        <div className="flex flex-wrap gap-2 border-t border-border/60 pt-4">
          <Button asChild variant="outline" size="sm">
            <Link to="/swap">Swap tokens</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/faucet">Get testnet tokens</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/dashboard/revenue">View revenue</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SettingToggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p id={id} className="text-sm font-medium">
          {label}
        </p>
        <p id={`${id}-description`} className="text-xs text-muted-foreground">
          {description}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        aria-describedby={`${id}-description`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
          checked ? 'bg-primary' : 'bg-foreground/20'
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}
