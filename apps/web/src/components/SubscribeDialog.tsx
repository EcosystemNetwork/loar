/**
 * SubscribeDialog — join a universe's free membership tiers.
 *
 * Tiers priced before paid memberships were withdrawn can't be joined, so they
 * aren't listed.
 */
import { useState } from 'react';
import { useWalletAuth } from '@/lib/wallet-auth';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { trpcClient } from '@/utils/trpc';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Crown,
  Star,
  Sparkles,
  Loader2,
  X,
  CheckCircle2,
  Clock,
  Zap,
  Eye,
  Vote,
  Gift,
  Film,
} from 'lucide-react';

interface SubscribeDialogProps {
  universeId: string;
  universeName?: string;
  onClose: () => void;
}

type JoinInput = Parameters<typeof trpcClient.subscriptions.subscribe.mutate>[0];

const TIER_CONFIG: Record<string, { icon: typeof Star; color: string; gradient: string }> = {
  BASIC: { icon: Star, color: 'text-blue-500', gradient: 'from-blue-500/10 to-blue-600/5' },
  PREMIUM: {
    icon: Crown,
    color: 'text-purple-500',
    gradient: 'from-orange-500/10 to-orange-600/5',
  },
  VIP: { icon: Sparkles, color: 'text-violet-500', gradient: 'from-violet-500/10 to-violet-600/5' },
};

const BENEFIT_ICONS: Record<string, typeof Eye> = {
  earlyAccess: Eye,
  votingBoost: Vote,
  premiumContent: Film,
  behindTheScenes: Zap,
  creditBonus: Gift,
};

export function SubscribeDialog({ universeId, universeName, onClose }: SubscribeDialogProps) {
  const { address } = useWalletAuth();
  const queryClient = useQueryClient();
  const [selectedTier, setSelectedTier] = useState<JoinInput['tier'] | null>(null);
  const [months, setMonths] = useState(1);

  const { data: allTiers, isLoading } = useQuery({
    queryKey: ['subscription-tiers', universeId],
    queryFn: () => trpcClient.subscriptions.getTiers.query({ universeId }),
  });

  const tiers = ((allTiers ?? []) as any[]).filter((t) => Number(t.pricePerMonth ?? 0) === 0);

  const { data: currentSub } = useQuery({
    queryKey: ['my-sub', universeId],
    queryFn: () =>
      trpcClient.subscriptions.hasAccess.query({
        universeId,
        uid: address ?? '',
        minTier: 'BASIC',
      }),
    enabled: !!address,
  });

  const join = useMutation({
    mutationFn: (input: JoinInput) => trpcClient.subscriptions.subscribe.mutate(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['my-sub', universeId] });
      toast.success('You joined this universe');
      onClose();
    },
    onError: (err) => toast.error(err.message || 'Could not join'),
  });

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-card rounded-2xl border border-border w-full max-w-lg p-6">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h2 className="text-xl font-bold text-foreground">Join</h2>
            {universeName && <p className="text-sm text-muted-foreground">{universeName}</p>}
          </div>
          <button onClick={onClose} className="text-zinc-400 hover:text-foreground">
            <X className="w-5 h-5" />
          </button>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
          </div>
        ) : tiers.length === 0 ? (
          <p className="text-center text-muted-foreground py-8">
            This universe has no memberships to join yet.
          </p>
        ) : (
          <div className="space-y-3">
            {tiers.map((tier) => {
              const config = TIER_CONFIG[tier.tier] || TIER_CONFIG.BASIC;
              const Icon = config.icon;
              const isSelected = selectedTier === tier.tier;
              const benefits = [
                'earlyAccess',
                'votingBoost',
                'premiumContent',
                'behindTheScenes',
                'creditBonus',
              ].filter((b) => tier[b]);

              return (
                <button
                  key={tier.tier}
                  onClick={() => setSelectedTier(tier.tier)}
                  className={`w-full p-4 rounded-xl border text-left transition-all ${
                    isSelected
                      ? 'border-primary bg-primary/5 ring-1 ring-primary'
                      : 'border-border hover:border-border bg-gradient-to-r ' + config.gradient
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <Icon className={`w-5 h-5 ${config.color}`} />
                      <span className="font-bold text-foreground">{tier.tier}</span>
                    </div>
                    <Badge variant="outline" className="text-xs">
                      Free
                    </Badge>
                  </div>
                  {benefits.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {benefits.map((b) => {
                        const BIcon = BENEFIT_ICONS[b] || CheckCircle2;
                        return (
                          <Badge key={b} variant="secondary" className="text-[10px]">
                            <BIcon className="w-2.5 h-2.5 mr-1" />
                            {b.replace(/([A-Z])/g, ' $1').trim()}
                          </Badge>
                        );
                      })}
                    </div>
                  )}
                </button>
              );
            })}

            {selectedTier && (
              <div className="pt-3 border-t border-border space-y-3">
                <div className="flex items-center gap-3">
                  <Label className="text-muted-foreground text-sm">Duration</Label>
                  <div className="flex gap-2">
                    {[1, 3, 6, 12].map((m) => (
                      <Button
                        key={m}
                        size="sm"
                        variant={months === m ? 'default' : 'outline'}
                        onClick={() => setMonths(m)}
                        className="h-8 text-xs"
                      >
                        {m}mo
                      </Button>
                    ))}
                  </div>
                </div>

                <Button
                  onClick={() => join.mutate({ universeId, tier: selectedTier, months })}
                  disabled={join.isPending || !address}
                  className="w-full h-11 font-bold"
                >
                  {join.isPending ? (
                    <Loader2 className="w-4 h-4 animate-spin mr-2" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 mr-2" />
                  )}
                  {address ? (join.isPending ? 'Joining…' : 'Join') : 'Sign in to join'}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
