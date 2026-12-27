/**
 * $LOAR Faucet — big, obvious testnet token claim page.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useReadContract, useChainId } from 'wagmi';
import { useWriteContract } from '@/hooks/useCircleWrite';
import { useWalletAccount as useAccount } from '@/hooks/useWalletAccount';
import { useWalletAuth } from '@/lib/wallet-auth';
import { formatUnits } from 'viem';
import { toast } from 'sonner';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Droplets, Coins, ArrowRight, CheckCircle2, ExternalLink } from 'lucide-react';
import { getEvmAddresses, isZeroAddress } from '@/configs/addresses';
import { SignInPrompt } from '@/components/SignInPrompt';
import { SEPOLIA_ETH_FAUCETS } from '@/lib/testnet-faucets';

const DRIP_SERVER = import.meta.env.VITE_SERVER_URL || 'http://localhost:3000';
const ZERO = '0x0000000000000000000000000000000000000000' as const;

function resolveLoarFaucet(chainId: number): `0x${string}` {
  const fromEnv = import.meta.env.VITE_LOAR_FAUCET_ADDRESS as string | undefined;
  if (fromEnv && /^0x[a-fA-F0-9]{40}$/.test(fromEnv) && !isZeroAddress(fromEnv as `0x${string}`)) {
    return fromEnv as `0x${string}`;
  }
  return getEvmAddresses(chainId)?.loarFaucet ?? ZERO;
}

export const Route = createFileRoute('/faucet')({
  component: FaucetPage,
});

const ERC20_ABI = [
  {
    name: 'balanceOf',
    type: 'function' as const,
    stateMutability: 'view' as const,
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

const FAUCET_ABI = [
  {
    name: 'claim',
    type: 'function' as const,
    stateMutability: 'nonpayable' as const,
    inputs: [],
    outputs: [],
  },
  {
    name: 'claimAmount',
    type: 'function' as const,
    stateMutability: 'view' as const,
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    name: 'faucetBalance',
    type: 'function' as const,
    stateMutability: 'view' as const,
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

function FaucetPage() {
  const { isConnected, address } = useAccount();
  // Circle email/social sessions never connect a wagmi connector. The drip
  // must follow the app session (cookie + /auth/me), which is what the
  // server checks, not wagmi's `isConnected`.
  const { isAuthenticated, sessionReady } = useWalletAuth();
  const chainId = useChainId();
  const { writeContractAsync } = useWriteContract();
  const [isClaiming, setIsClaiming] = useState(false);
  const [justClaimed, setJustClaimed] = useState(false);
  const [dripStatus, setDripStatus] = useState<string | null>(null);
  const [isDripping, setIsDripping] = useState(false);

  const addrs = getEvmAddresses(chainId);
  const LOAR_TOKEN_ADDRESS: `0x${string}` = addrs?.loarToken ?? ZERO;
  const LOAR_FAUCET_ADDRESS = resolveLoarFaucet(chainId);
  const hasFaucet = !isZeroAddress(LOAR_FAUCET_ADDRESS);

  const { data: claimAmountData } = useReadContract({
    address: LOAR_FAUCET_ADDRESS,
    abi: FAUCET_ABI,
    functionName: 'claimAmount',
    query: { enabled: hasFaucet },
  });

  const { data: faucetBalanceData } = useReadContract({
    address: LOAR_FAUCET_ADDRESS,
    abi: FAUCET_ABI,
    functionName: 'faucetBalance',
    query: { enabled: hasFaucet },
  });

  // User's $LOAR balance
  const { data: userBalanceRaw, refetch: refetchBalance } = useReadContract({
    address: LOAR_TOKEN_ADDRESS,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    query: {
      enabled: !!address && !isZeroAddress(LOAR_TOKEN_ADDRESS),
      refetchInterval: 15000,
    },
  });

  const faucetAmount = claimAmountData ? Number(formatUnits(claimAmountData as bigint, 18)) : 1000;
  const faucetBalance = faucetBalanceData
    ? Number(formatUnits(faucetBalanceData as bigint, 18))
    : null;
  const userBalance =
    userBalanceRaw != null ? Number(formatUnits(userBalanceRaw as bigint, 18)) : 0;

  // No cooldown — testnet faucet is unlimited

  const handleDrip = async () => {
    if (!isAuthenticated) return;
    setIsDripping(true);
    setDripStatus(null);
    try {
      const res = await fetch(`${DRIP_SERVER}/api/faucet/sepolia`, {
        method: 'POST',
        credentials: 'include',
      });
      const body = (await res.json().catch(() => ({}))) as { status?: string; error?: string };
      if (!res.ok) {
        setDripStatus(body.error || 'Could not send testnet ETH.');
        return;
      }
      if (body.status === 'sent') {
        setDripStatus('Sepolia ETH is on the way. It can take a minute to show up in your wallet.');
      } else if (body.status === 'sufficient') {
        setDripStatus('Your wallet already has enough Sepolia ETH for gas.');
      } else if (body.status === 'cooldown') {
        setDripStatus('A drip was already sent recently. Give it a minute, then refresh.');
      } else if (body.status === 'sponsor_empty' || body.status === 'unconfigured') {
        setDripStatus(
          'In-app ETH isn’t available on this deployment yet. Use one of the faucets below — they work for new wallets.'
        );
      } else if (body.status === 'daily_cap') {
        setDripStatus('The in-app drip has hit its daily limit. Use a public faucet below.');
      } else {
        setDripStatus('Could not send testnet ETH. Use a public faucet below.');
      }
    } catch {
      setDripStatus('Could not reach the drip service. Use a public faucet below.');
    } finally {
      setIsDripping(false);
    }
  };

  const handleClaim = async () => {
    if (!hasFaucet) return;
    setIsClaiming(true);
    try {
      toast.info('Confirm faucet claim in your wallet...');
      await writeContractAsync({
        address: LOAR_FAUCET_ADDRESS,
        abi: FAUCET_ABI,
        functionName: 'claim',
      });
      toast.success(`Claimed ${faucetAmount.toLocaleString()} $LOAR!`);
      setJustClaimed(true);
      refetchBalance();
    } catch (err) {
      if (err instanceof Error && !err.message.includes('rejected')) {
        toast.error('Faucet claim failed: ' + err.message);
      }
    } finally {
      setIsClaiming(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      {/* Hero Section */}
      <div className="relative overflow-hidden">
        {/* Gradient background */}
        <div className="absolute inset-0 bg-gradient-to-b from-emerald-950/40 via-background to-background" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-emerald-500/10 via-transparent to-transparent" />

        <div className="relative max-w-2xl mx-auto px-4 pt-16 pb-12 text-center">
          {/* Icon */}
          <div className="inline-flex items-center justify-center w-24 h-24 rounded-full bg-emerald-500/15 border-2 border-emerald-500/30 mb-8">
            <Droplets className="w-12 h-12 text-emerald-400" />
          </div>

          <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight text-foreground mb-4">
            $LOAR Faucet
          </h1>
          <p className="text-lg text-muted-foreground max-w-md mx-auto">
            Get Sepolia ETH for gas, and claim testnet{' '}
            <span className="text-emerald-400 font-semibold">$LOAR</span> when it’s available.
            Neither has real-world value.
          </p>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-xl mx-auto px-4 -mt-2 pb-16 space-y-6">
        <Card className="border-sky-700/40 bg-background/80">
          <CardContent className="p-6 space-y-4">
            <div>
              <p className="text-sm text-sky-300/80 uppercase tracking-wider font-medium">
                Sepolia ETH
              </p>
              <h2 className="text-2xl font-bold mt-1">Gas for creating a universe</h2>
              <p className="text-sm text-muted-foreground mt-2">
                A new wallet starts at zero. $LOAR does not pay gas. Alchemy’s faucet also refuses
                wallets that don’t already hold mainnet ETH, so it won’t help here.
              </p>
            </div>
            {!sessionReady ? (
              <p className="text-sm text-muted-foreground">Checking your sign-in…</p>
            ) : !isAuthenticated ? (
              <SignInPrompt variant="inline" title="Sign in to request Sepolia ETH" />
            ) : (
              <button
                type="button"
                disabled={isDripping}
                onClick={handleDrip}
                className="w-full py-4 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-lg font-bold rounded-xl"
              >
                {isDripping ? 'Requesting…' : 'Send me testnet ETH'}
              </button>
            )}
            {dripStatus && <p className="text-sm text-muted-foreground">{dripStatus}</p>}
            <div className="space-y-2">
              {SEPOLIA_ETH_FAUCETS.map((f) => (
                <a
                  key={f.url}
                  href={f.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between p-3 rounded-lg border border-border hover:border-sky-700/40"
                >
                  <span>
                    <span className="block text-sm font-medium">{f.name}</span>
                    <span className="block text-xs text-muted-foreground">{f.note}</span>
                  </span>
                  <ExternalLink className="h-4 w-4 text-muted-foreground shrink-0" />
                </a>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Claim Card */}
        <Card className="border-emerald-700/40 bg-background/80 backdrop-blur-sm overflow-hidden">
          {/* Claim amount banner */}
          <div className="bg-emerald-600/15 border-b border-emerald-700/30 px-6 py-4 text-center">
            <p className="text-sm text-emerald-400/80 uppercase tracking-wider font-medium mb-1">
              Claim Amount
            </p>
            <p className="text-5xl font-extrabold text-emerald-400">
              {faucetAmount.toLocaleString()}
            </p>
            <p className="text-sm text-emerald-400/60 mt-1">$LOAR tokens per claim</p>
          </div>

          <CardContent className="p-6 space-y-6">
            {/* Status / Claim button */}
            {!hasFaucet ? (
              <div className="text-center py-6 space-y-2">
                <p className="text-muted-foreground">Testnet $LOAR claims aren’t available yet.</p>
                <p className="text-xs text-muted-foreground">
                  You don’t need $LOAR to create a universe. Sepolia ETH above is what pays gas.
                </p>
              </div>
            ) : !isConnected ? (
              <SignInPrompt variant="inline" title="Sign in to claim testnet $LOAR" />
            ) : justClaimed ? (
              <div className="text-center py-6 space-y-4">
                <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-emerald-500/15 border-2 border-emerald-500/40">
                  <CheckCircle2 className="w-8 h-8 text-emerald-400" />
                </div>
                <div>
                  <p className="text-xl font-bold text-emerald-400">
                    {faucetAmount.toLocaleString()} $LOAR Claimed!
                  </p>
                  <p className="text-sm text-muted-foreground mt-1">
                    Tokens have been sent to your wallet
                  </p>
                </div>
                <Button
                  variant="outline"
                  className="border-emerald-700/50 text-emerald-400 hover:bg-emerald-950/50"
                  onClick={() => setJustClaimed(false)}
                >
                  Done
                </Button>
              </div>
            ) : (
              <button
                disabled={isClaiming}
                onClick={handleClaim}
                className="w-full py-5 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xl font-bold rounded-xl transition-all shadow-lg shadow-emerald-900/40 hover:shadow-emerald-800/50 hover:scale-[1.01]"
              >
                {isClaiming ? (
                  <span className="flex items-center justify-center gap-3">
                    <svg className="animate-spin h-6 w-6" viewBox="0 0 24 24" fill="none">
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                      />
                    </svg>
                    Claiming...
                  </span>
                ) : (
                  <span className="flex items-center justify-center gap-3">
                    <Droplets className="w-6 h-6" />
                    Claim {faucetAmount.toLocaleString()} $LOAR
                  </span>
                )}
              </button>
            )}

            {/* Your balance */}
            {isConnected && (
              <div className="flex items-center justify-between bg-card/60 rounded-lg px-4 py-3 border border-border">
                <div className="flex items-center gap-2.5">
                  <Coins className="w-5 h-5 text-violet-400" />
                  <span className="text-sm text-muted-foreground">Your $LOAR Balance</span>
                </div>
                <span className="text-lg font-bold text-emerald-400">
                  {userBalance.toLocaleString()}
                </span>
              </div>
            )}

            {/* Faucet supply */}
            {faucetBalance !== null && (
              <div className="flex items-center justify-between bg-card/60 rounded-lg px-4 py-3 border border-border">
                <span className="text-sm text-muted-foreground">Faucet Supply</span>
                <span className="text-sm font-medium text-foreground/80">
                  {faucetBalance.toLocaleString()} $LOAR remaining
                </span>
              </div>
            )}
          </CardContent>
        </Card>

        {/* CTA to use tokens */}
        <Card className="border-border bg-background/60">
          <CardContent className="p-5">
            <p className="text-sm font-medium text-foreground/80 mb-3">
              What can you do with $LOAR?
            </p>
            <div className="space-y-2.5">
              <Link
                to="/credits"
                className="flex items-center justify-between p-3 rounded-lg bg-card/50 border border-border hover:border-violet-700/40 hover:bg-violet-950/20 transition-colors group"
              >
                <div className="flex items-center gap-3">
                  <Coins className="w-5 h-5 text-violet-400" />
                  <div>
                    <p className="text-sm font-medium text-foreground">Buy Credits</p>
                    <p className="text-xs text-muted-foreground">
                      Generate images, video, music, and more
                    </p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-muted-foreground/70 group-hover:text-violet-400 transition-colors" />
              </Link>
              <Link
                to="/tokens"
                className="flex items-center justify-between p-3 rounded-lg bg-card/50 border border-border hover:border-purple-700/40 hover:bg-purple-950/20 transition-colors group"
              >
                <div className="flex items-center gap-3">
                  <svg
                    className="w-5 h-5 text-purple-400"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 2L2 7l10 5 10-5-10-5z" />
                    <path d="M2 17l10 5 10-5" />
                    <path d="M2 12l10 5 10-5" />
                  </svg>
                  <div>
                    <p className="text-sm font-medium text-foreground">Launchpad</p>
                    <p className="text-xs text-muted-foreground">
                      Trade universe tokens and support creators
                    </p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-muted-foreground/70 group-hover:text-purple-400 transition-colors" />
              </Link>
            </div>
          </CardContent>
        </Card>

        {/* Info */}
        <p className="text-center text-xs text-muted-foreground/70">
          This faucet distributes testnet $LOAR tokens. Tokens have no monetary value.
          <br />
          No cooldown — claim as often as you need.
        </p>
      </div>
    </div>
  );
}
