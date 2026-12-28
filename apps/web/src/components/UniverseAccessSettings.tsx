/**
 * UniverseAccessSettings — who can open a universe.
 *
 *   - Open: everyone
 *   - Members: people who join one of its free membership tiers
 */
import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { trpcClient } from '@/utils/trpc';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Crown, Lock, Unlock, Loader2, Save, EyeOff } from 'lucide-react';

interface UniverseAccessSettingsProps {
  universeId: string;
  onClose: () => void;
}

type AccessModel = 'open' | 'subscription';

interface TierConfig {
  tier: string;
  /** Priced before paid memberships were withdrawn, so nobody can join it now. */
  wasPaid: boolean;
  earlyAccess: boolean;
  votingBoost: boolean;
  premiumContent: boolean;
  behindTheScenes: boolean;
  creditBonus: number;
}

const DEFAULT_TIERS: Record<string, TierConfig> = {
  BASIC: {
    tier: 'BASIC',
    wasPaid: false,
    earlyAccess: true,
    votingBoost: false,
    premiumContent: false,
    behindTheScenes: false,
    creditBonus: 0,
  },
  PREMIUM: {
    tier: 'PREMIUM',
    wasPaid: false,
    earlyAccess: true,
    votingBoost: true,
    premiumContent: true,
    behindTheScenes: false,
    creditBonus: 100,
  },
  VIP: {
    tier: 'VIP',
    wasPaid: false,
    earlyAccess: true,
    votingBoost: true,
    premiumContent: true,
    behindTheScenes: true,
    creditBonus: 500,
  },
};

export function UniverseAccessSettings({ universeId, onClose }: UniverseAccessSettingsProps) {
  const queryClient = useQueryClient();
  const [accessModel, setAccessModel] = useState<AccessModel>('open');
  const [isPrivate, setIsPrivate] = useState(false);
  const [initialIsPrivate, setInitialIsPrivate] = useState(false);
  const [tiers, setTiers] = useState<TierConfig[]>([
    { ...DEFAULT_TIERS.BASIC },
    { ...DEFAULT_TIERS.PREMIUM },
    { ...DEFAULT_TIERS.VIP },
  ]);
  const [saving, setSaving] = useState(false);

  // Load existing access model
  const { data: currentAccessModel, isLoading: isLoadingAccess } = useQuery({
    queryKey: ['access-model', universeId],
    queryFn: () => trpcClient.universes.getAccessModel.query({ universeId }),
  });

  // Load the universe doc so we can read the owner-controlled `isPrivate` flag.
  // Uses the owner-authenticated `universes.get` path (auth token is attached
  // by the tRPC client), so this fetch succeeds even when the universe is
  // already private.
  const { data: universeDoc } = useQuery({
    queryKey: ['universe-privacy', universeId],
    queryFn: () => trpcClient.universes.get.query({ id: universeId }),
  });

  // Sync state when data loads
  useEffect(() => {
    if (currentAccessModel?.accessModel) {
      // Older universes may still be saved as `both` or `token_gate`.
      setAccessModel(currentAccessModel.accessModel === 'open' ? 'open' : 'subscription');
    }
  }, [currentAccessModel]);

  useEffect(() => {
    const value = Boolean((universeDoc?.data as { isPrivate?: boolean } | undefined)?.isPrivate);
    setIsPrivate(value);
    setInitialIsPrivate(value);
  }, [universeDoc]);

  const { data: existingTiers, isLoading: isLoadingTiers } = useQuery({
    queryKey: ['subscription-tiers', universeId],
    queryFn: () => trpcClient.subscriptions.getTiers.query({ universeId }),
  });

  // Sync tiers when loaded
  useEffect(() => {
    if (existingTiers && Array.isArray(existingTiers) && existingTiers.length > 0) {
      setTiers(
        existingTiers.map((t: any) => ({
          tier: t.tier || 'BASIC',
          wasPaid: Number(t.pricePerMonth ?? 0) !== 0,
          earlyAccess: t.earlyAccess ?? false,
          votingBoost: t.votingBoost ?? false,
          premiumContent: t.premiumContent ?? false,
          behindTheScenes: t.behindTheScenes ?? false,
          creditBonus: t.creditBonus ?? 0,
        }))
      );
    }
  }, [existingTiers]);

  const updateTier = (index: number, field: keyof TierConfig, value: any) => {
    const next = [...tiers];
    (next[index] as any)[field] = value;
    setTiers(next);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      // Persist the privacy toggle first — it's independent from access model
      // and we want it to take effect even if a downstream tier save fails.
      if (isPrivate !== initialIsPrivate) {
        await trpcClient.universes.setPrivate.mutate({ universeId, isPrivate });
      }

      // Save the access model choice
      await trpcClient.universes.updateAccessModel.mutate({
        universeId,
        accessModel,
      });

      if (accessModel === 'subscription') {
        const tierErrors: string[] = [];
        for (const tier of tiers) {
          try {
            await trpcClient.subscriptions.configureTier.mutate({
              universeId,
              tier: tier.tier as 'FREE' | 'BASIC' | 'PREMIUM' | 'VIP',
              pricePerMonth: '0',
              earlyAccess: tier.earlyAccess,
              votingBoost: tier.votingBoost,
              premiumContent: tier.premiumContent,
              behindTheScenes: tier.behindTheScenes,
              creditBonus: tier.creditBonus,
            });
          } catch (err) {
            tierErrors.push(`${tier.tier}: ${err instanceof Error ? err.message : 'failed'}`);
          }
        }
        if (tierErrors.length > 0) {
          toast.error(`Some tiers failed to save: ${tierErrors.join(', ')}`);
        }
      }

      queryClient.invalidateQueries({ queryKey: ['subscription-tiers', universeId] });
      queryClient.invalidateQueries({ queryKey: ['access-model', universeId] });
      queryClient.invalidateQueries({ queryKey: ['universe-privacy', universeId] });
      queryClient.invalidateQueries({ queryKey: ['universes', 'all'] });
      toast.success('Access settings saved');
      onClose();
    } catch (err: any) {
      toast.error(err?.message ?? 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const isLoading = isLoadingAccess || isLoadingTiers;

  const accessOptions: { value: AccessModel; label: string; icon: typeof Unlock; desc: string }[] =
    [
      { value: 'open', label: 'Open', icon: Unlock, desc: 'Free for everyone' },
      { value: 'subscription', label: 'Members', icon: Crown, desc: 'Free to join, with tiers' },
    ];

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-card rounded-2xl border border-border w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6">
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
            <Lock className="w-5 h-5" /> Access Settings
          </h2>
          <button onClick={onClose} className="text-zinc-400 hover:text-foreground text-sm">
            Cancel
          </button>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            <span className="ml-2 text-sm text-muted-foreground">Loading settings...</span>
          </div>
        ) : (
          <>
            {/* Privacy toggle — owner-controlled visibility. Independent from
                the access model below: a public-open universe can still be
                flipped private to pull it + all its content off every public
                surface (gallery, landing page, search, wiki, lineage). */}
            <Card className="mb-6 border-border bg-muted/50">
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <EyeOff
                        className={`w-4 h-4 ${isPrivate ? 'text-violet-400' : 'text-muted-foreground'}`}
                      />
                      <span className="text-sm font-semibold text-foreground">
                        Private universe
                      </span>
                      {isPrivate && (
                        <Badge className="bg-violet-500/20 text-violet-300 border-violet-500/40">
                          On
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Hide this universe and all of its content (gallery, wiki, search, landing
                      page) from the public. You will still see everything.
                    </p>
                  </div>
                  <button
                    role="switch"
                    aria-checked={isPrivate}
                    onClick={() => setIsPrivate((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-zinc-900 ${
                      isPrivate ? 'bg-violet-500' : 'bg-foreground/10'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                        isPrivate ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </CardContent>
            </Card>

            {/* Access Model Selector */}
            <div className="grid grid-cols-2 gap-2 mb-6">
              {accessOptions.map((opt) => {
                const Icon = opt.icon;
                const selected = accessModel === opt.value;
                return (
                  <button
                    key={opt.value}
                    onClick={() => setAccessModel(opt.value)}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      selected
                        ? 'border-primary bg-primary/10'
                        : 'border-border hover:border-border'
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <Icon
                        className={`w-4 h-4 ${selected ? 'text-primary' : 'text-muted-foreground'}`}
                      />
                      <span className="text-sm font-semibold text-foreground">{opt.label}</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground">{opt.desc}</p>
                  </button>
                );
              })}
            </div>

            {/* Subscription Tiers Config */}
            {accessModel === 'subscription' && (
              <div className="space-y-3 mb-6">
                <h3 className="text-sm font-semibold text-foreground/80 flex items-center gap-2">
                  <Crown className="w-4 h-4 text-purple-500" />
                  Membership tiers
                </h3>
                {tiers.map((tier, i) => (
                  <Card key={tier.tier} className="border-border bg-muted/50">
                    <CardContent className="p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <Badge variant="outline">{tier.tier}</Badge>
                        <span className="text-xs text-muted-foreground">
                          {tier.wasPaid
                            ? 'Was paid. Saving makes it free to join.'
                            : 'Free to join'}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            'earlyAccess',
                            'votingBoost',
                            'premiumContent',
                            'behindTheScenes',
                          ] as const
                        ).map((b) => (
                          <button
                            key={b}
                            onClick={() => updateTier(i, b, !tier[b])}
                            className={`px-2 py-1 rounded text-[10px] border transition-colors ${
                              tier[b]
                                ? 'border-primary/50 bg-primary/10 text-primary'
                                : 'border-border text-muted-foreground hover:border-muted-foreground/30'
                            }`}
                          >
                            {b.replace(/([A-Z])/g, ' $1').trim()}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-2">
                        <Label className="text-[10px] text-muted-foreground">Credit bonus:</Label>
                        <Input
                          type="number"
                          min="0"
                          value={tier.creditBonus}
                          onChange={(e) =>
                            updateTier(i, 'creditBonus', parseInt(e.target.value) || 0)
                          }
                          className="w-20 h-7 text-xs bg-card border-border"
                        />
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}

            <Button onClick={handleSave} disabled={saving} className="w-full h-11 font-bold">
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              {saving ? 'Saving...' : 'Save Access Settings'}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
