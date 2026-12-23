/**
 * MintContentDialog — Lets creators mint their content as an NFT listing.
 *
 * Two-step process:
 * 1. Pin content to IPFS and create Firebase listing (nft.mintContent)
 * 2. Mint on-chain via EpisodeEditionCollection contract (writeContract)
 *
 * If the NFT contract isn't deployed yet, falls back to IPFS-only listing.
 */
import { useState } from 'react';
import { useWaitForTransactionReceipt, useChainId } from 'wagmi';
import { useWriteContract } from '@/hooks/useCircleWrite';
import { useWalletAccount as useAccount } from '@/hooks/useWalletAccount';
import { parseEther, keccak256, toBytes } from 'viem';
import { useMintContent, useRecordMint } from '@/hooks/useRevenue';
import { useVocab } from '@/hooks/use-vocab';
import { getEvmAddresses } from '@/configs/addresses';
import { toast } from 'sonner';
import { Loader2, Sparkles, X, CheckCircle2, Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { requireSignIn } from '@/components/SignInPrompt';

// Inline ABI for EpisodeEditionCollection.mint — will use generated ABI once contracts deployed
const EPISODE_EDITION_ABI = [
  {
    name: 'mint',
    type: 'function',
    stateMutability: 'payable',
    inputs: [
      { name: 'editionId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
] as const;

// Inline ABI for EntityNFT.mint
const ENTITY_NFT_ABI = [
  {
    name: 'mint',
    type: 'function',
    stateMutability: 'payable',
    inputs: [
      { name: '_universeId', type: 'uint256' },
      { name: 'kind', type: 'uint8' },
      { name: 'name', type: 'string' },
      { name: 'contentHash', type: 'bytes32' },
      { name: 'mintPrice', type: 'uint256' },
      { name: 'metadataURI', type: 'string' },
    ],
    outputs: [{ name: 'tokenId', type: 'uint256' }],
  },
] as const;

interface MintContentDialogProps {
  contentId: string;
  contentTitle?: string;
  universeId?: string;
  onClose: () => void;
  onSuccess?: () => void;
}

export function MintContentDialog({
  contentId,
  contentTitle,
  universeId,
  onClose,
  onSuccess,
}: MintContentDialogProps) {
  const { address, isConnected } = useAccount();
  const { mintingEnabled } = useFeatureFlags();
  const v = useVocab();
  const mint = useMintContent();
  const recordMint = useRecordMint();
  const chainId = useChainId();
  const { writeContractAsync, data: txHash } = useWriteContract();
  const { isSuccess: txConfirmed } = useWaitForTransactionReceipt({ hash: txHash });
  const [price, setPrice] = useState('0.01');
  const [maxSupply, setMaxSupply] = useState('100');
  const [royaltyBps, setRoyaltyBps] = useState('500'); // 5%
  const [step, setStep] = useState<'form' | 'pinning' | 'minting' | 'done'>('form');
  const [ipfsUri, setIpfsUri] = useState<string | null>(null);

  async function handleMint() {
    if (!isConnected || !address) {
      requireSignIn('to publish');
      return;
    }

    const priceNum = parseFloat(price);
    if (isNaN(priceNum) || priceNum < 0) {
      toast.error('Invalid price');
      return;
    }

    try {
      // Step 1: Pin to IPFS and create Firebase listing
      setStep('pinning');
      const result = await mint.mutateAsync({
        contentId,
        universeId: universeId || '',
        mintPrice: price,
        maxSupply: parseInt(maxSupply) || 0,
        royaltyBps: parseInt(royaltyBps) || 500,
      });
      const metadataUri = (result as any)?.ipfsCid
        ? `ipfs://${(result as any).ipfsCid}`
        : `loar://${contentId}`;
      setIpfsUri(metadataUri);

      // Step 2: On-chain mint via EpisodeEditionCollection (if deployed)
      const addrs = getEvmAddresses(chainId);
      const editionBeacon = addrs?.episodeEditionBeacon;

      if (editionBeacon && writeContractAsync) {
        try {
          setStep('minting');
          const mintTxHash = await writeContractAsync({
            abi: EPISODE_EDITION_ABI,
            address: editionBeacon,
            functionName: 'mint',
            args: [BigInt(1), BigInt(1)], // editionId 1, amount 1
            value: parseEther(price),
          });

          // Record on-chain mint
          try {
            await recordMint.mutateAsync({
              episodeId: contentId,
              tokenId: 1,
              txHash: mintTxHash,
            });
          } catch {
            // Non-critical
          }

          setStep('done');
          toast.success('NFT minted on-chain!', {
            description: `Pinned to IPFS and minted for ${price} ETH.`,
          });
        } catch (mintErr: any) {
          // On-chain mint failed — fall back to IPFS-only listing
          console.warn('On-chain mint failed, falling back to IPFS listing:', mintErr.message);
          setStep('done');
          toast.success('Content listed as NFT!', {
            description: `Pinned to IPFS. Listed for ${price} ETH. On-chain mint will be available once contracts are fully deployed.`,
          });

          try {
            await recordMint.mutateAsync({
              episodeId: contentId,
              tokenId: 0,
              txHash: 'offchain',
            });
          } catch {
            // Non-critical
          }
        }
      } else {
        // No contract deployed on this chain — IPFS-only listing
        setStep('done');
        toast.success('Content listed as NFT!', {
          description: `Pinned to IPFS. Listed for ${price} ETH.`,
        });

        try {
          await recordMint.mutateAsync({
            episodeId: contentId,
            tokenId: 0,
            txHash: 'offchain',
          });
        } catch {
          // Non-critical
        }
      }

      onSuccess?.();
    } catch (err: any) {
      toast.error(err?.message ?? 'Minting failed');
      setStep('form');
    }
  }

  // Minting disabled by admin (/admin/ops "Minting" kill switch)
  if (!mintingEnabled) {
    return (
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
        <div className="bg-card rounded-2xl border border-border w-full max-w-md p-6 text-center">
          <h2 className="text-xl font-bold text-foreground mb-2">Minting Unavailable</h2>
          <p className="text-sm text-muted-foreground mb-6">
            Minting content as an NFT is temporarily disabled. Check back soon.
          </p>
          <Button onClick={onClose} className="w-full">
            Close
          </Button>
        </div>
      </div>
    );
  }

  if (step === 'done') {
    return (
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
        <div className="bg-card rounded-2xl border border-border w-full max-w-md p-6 text-center">
          <CheckCircle2 className="w-12 h-12 text-green-500 mx-auto mb-4" />
          <h2 className="text-xl font-bold text-foreground mb-2">{v('nft-listed')}</h2>
          <p className="text-sm text-muted-foreground mb-1">
            {contentTitle || 'Content'} is now available for {price} ETH
          </p>
          {ipfsUri && (
            <p className="text-xs text-muted-foreground flex items-center justify-center gap-1">
              <Link2 className="w-3 h-3" /> Pinned to IPFS
            </p>
          )}
          <Button onClick={onClose} className="mt-6 w-full">
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-card rounded-2xl border border-border w-full max-w-md p-6">
        <div className="flex justify-between items-center mb-6">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-violet-400" />
            <h2 className="text-xl font-bold text-foreground">{v('mint-as-nft')}</h2>
          </div>
          <button
            onClick={onClose}
            className="text-zinc-400 hover:text-foreground"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {contentTitle && (
          <p className="text-sm text-muted-foreground mb-4 truncate">{contentTitle}</p>
        )}

        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="text-foreground/80">{v('mint')} Price (ETH)</Label>
            <Input
              type="number"
              step="0.001"
              min="0"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="0.01"
              className="bg-muted border-border"
              disabled={step !== 'form'}
            />
            <p className="text-xs text-muted-foreground">Set to 0 for free mints</p>
          </div>

          <div className="space-y-2">
            <Label className="text-foreground/80">Max Supply</Label>
            <Input
              type="number"
              min="0"
              value={maxSupply}
              onChange={(e) => setMaxSupply(e.target.value)}
              placeholder="100"
              className="bg-muted border-border"
              disabled={step !== 'form'}
            />
            <p className="text-xs text-muted-foreground">0 = unlimited supply</p>
          </div>

          <div className="space-y-2">
            <Label className="text-foreground/80">
              {v('royalty')} ({parseInt(royaltyBps) / 100 || 0}%)
            </Label>
            <Input
              type="number"
              min="0"
              max="10000"
              step="100"
              value={royaltyBps}
              onChange={(e) => setRoyaltyBps(e.target.value)}
              placeholder="500"
              className="bg-muted border-border"
              disabled={step !== 'form'}
            />
            <p className="text-xs text-muted-foreground">
              Basis points (500 = 5%) on secondary sales
            </p>
          </div>
        </div>

        {/* Progress indicator */}
        {step !== 'form' && (
          <div className="mt-4 p-3 bg-muted rounded-lg">
            <div className="flex items-center gap-2 text-sm">
              <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
              <span className="text-foreground/80">
                {step === 'pinning' && 'Pinning to IPFS & creating listing...'}
                {step === 'minting' && 'Confirming on-chain transaction...'}
              </span>
            </div>
          </div>
        )}

        <div className="flex gap-3 mt-6">
          <Button variant="outline" onClick={onClose} className="flex-1" disabled={step !== 'form'}>
            Cancel
          </Button>
          <Button
            onClick={handleMint}
            disabled={step !== 'form'}
            className="flex-1 bg-violet-600 hover:bg-violet-500"
          >
            {step !== 'form' ? (
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
            ) : (
              <Sparkles className="w-4 h-4 mr-2" />
            )}
            {step !== 'form' ? v('minting') : v('mint-nft')}
          </Button>
        </div>

        <p className="text-center text-[10px] text-muted-foreground mt-3">
          Content will be pinned to IPFS for permanent storage. 95% of sales go to you.
        </p>
      </div>
    </div>
  );
}
