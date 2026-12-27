/**
 * QuestsPanel — the Feature Tour plus quest list and affiliate section.
 *
 * The Feature Tour is a questline that walks a user through every part of
 * LOAR: each step links to the page where the feature lives and pays credits
 * once the server sees it used. The Grand Tour pays a bonus for finishing all
 * of them.
 *
 * `variant="compact"` is the dashboard sidebar card (tour progress and the
 * next steps). `variant="full"` is the /quests page.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { toast } from 'sonner';

// ── Types ─────────────────────────────────────────────────────────────

interface Quest {
  id: string;
  category: string;
  track?: string;
  title: string;
  description: string;
  loarReward: number;
  targetCount: number;
  icon: string;
  repeatable: boolean;
  cta?: { label: string; href: string };
  currentCount: number;
  claimed?: boolean;
  isCompleted: boolean;
  isClaimable: boolean;
  progressPercent: number;
}

const GRAND_TOUR_ID = 'feature_tour_complete';

// ── Labels ────────────────────────────────────────────────────────────

const questIcons: Record<string, string> = {
  wallet: '\u{1F4B3}',
  video: '\u{1F3AC}',
  globe: '\u{1F30D}',
  user: '\u{1F464}',
  edit: '\u{270F}\u{FE0F}',
  calendar: '\u{1F4C5}',
  film: '\u{1F3A5}',
  share: '\u{1F517}',
  vote: '\u{1F5F3}\u{FE0F}',
  users: '\u{1F465}',
  crown: '\u{1F451}',
  handshake: '\u{1F91D}',
  layers: '\u{1F4DA}',
  trophy: '\u{1F3C6}',
  cpu: '\u{1F916}',
  diamond: '\u{1F48E}',
  image: '\u{1F5BC}\u{FE0F}',
  mic: '\u{1F399}\u{FE0F}',
  music: '\u{1F3B5}',
  cube: '\u{1F9CA}',
  eraser: '\u{1FA84}',
  lips: '\u{1F444}',
  scissors: '\u{2702}\u{FE0F}',
  captions: '\u{1F4AC}',
  text: '\u{1F4DD}',
  book: '\u{1F4D6}',
  clapper: '\u{1F3AC}',
  sliders: '\u{1F39A}\u{FE0F}',
  download: '\u{1F4E5}',
  chat: '\u{1F5E8}\u{FE0F}',
  grid: '\u{1F5C2}\u{FE0F}',
  notebook: '\u{1F4D3}',
  heart: '\u{2764}\u{FE0F}',
  shop: '\u{1F6CD}\u{FE0F}',
};

const categoryLabels: Record<string, string> = {
  feature_tour: 'Feature Tour',
  onboarding: 'Getting Started',
  engagement: 'Daily',
  social: 'Social & Referrals',
  power_user: 'Power User',
};

const trackLabels: Record<string, string> = {
  create: 'Create',
  edit: 'Edit',
  story: 'Story',
  community: 'Community',
  market: 'Market',
};
const TRACK_ORDER = ['create', 'edit', 'story', 'community', 'market'];

const categoryColors: Record<string, string> = {
  feature_tour: 'border-l-cyan-600',
  onboarding: 'border-l-blue-600',
  engagement: 'border-l-green-600',
  social: 'border-l-purple-600',
  power_user: 'border-l-violet-600',
};

/** Steps the Grand Tour counts: one-off onboarding and tour quests. */
function isTourStep(q: Quest) {
  return (
    (q.category === 'onboarding' || q.category === 'feature_tour') &&
    !q.repeatable &&
    q.id !== GRAND_TOUR_ID
  );
}

function isDone(q: Quest) {
  return q.claimed || q.currentCount >= q.targetCount;
}

// ── Hooks ─────────────────────────────────────────────────────────────

function useQuests() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['quests'],
    queryFn: () => trpcClient.quests.list.query(),
  });
  const claim = useMutation({
    mutationFn: (questId: string) => trpcClient.quests.claimReward.mutate({ questId }),
    onSuccess: (data) => {
      toast.success(`Claimed ${data.loarTokensEarned} credits!`);
      queryClient.invalidateQueries({ queryKey: ['quests'] });
      queryClient.invalidateQueries({ queryKey: ['creditBalance'] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to claim reward');
    },
  });
  return { quests: (query.data || []) as Quest[], isLoading: query.isLoading, claim };
}

// ── Quest Card ────────────────────────────────────────────────────────

function QuestCard({
  quest,
  onClaim,
  claimingId,
}: {
  quest: Quest;
  onClaim: (id: string) => void;
  claimingId: string | null;
}) {
  const icon = questIcons[quest.icon] || '\u{2B50}';
  const done = isDone(quest);
  const showGo = !!quest.cta && !done && !quest.isClaimable;

  return (
    <div
      className={`bg-zinc-900 rounded-lg p-3 border-l-2 ${
        quest.isClaimable
          ? 'border-l-violet-500 ring-1 ring-violet-500/20'
          : quest.claimed || (quest.isCompleted && !quest.isClaimable)
            ? 'border-l-green-600 opacity-60'
            : categoryColors[quest.category] || 'border-l-zinc-700'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 flex-1 min-w-0">
          <span className="text-lg" aria-hidden>
            {icon}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium text-foreground">{quest.title}</span>
              {quest.repeatable && (
                <span className="text-[9px] px-1 py-0.5 rounded bg-muted text-muted-foreground">
                  REPEATABLE
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">{quest.description}</p>

            {quest.targetCount > 1 && (
              <div className="mt-2">
                <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1">
                  <span>
                    {quest.currentCount}/{quest.targetCount}
                  </span>
                  <span>{quest.progressPercent}%</span>
                </div>
                <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      quest.isClaimable ? 'bg-violet-500' : done ? 'bg-green-600' : 'bg-blue-600'
                    }`}
                    style={{ width: `${quest.progressPercent}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className="text-violet-400 text-xs font-bold whitespace-nowrap">
            +{quest.loarReward}
          </span>
          {quest.isClaimable && (
            <button
              onClick={() => onClaim(quest.id)}
              disabled={claimingId !== null}
              className="px-2 py-1 bg-violet-600 hover:bg-violet-500 text-white text-[10px] rounded font-medium transition-colors disabled:opacity-50"
            >
              {claimingId === quest.id ? 'Claiming...' : 'Claim'}
            </button>
          )}
          {quest.claimed && <span className="text-[10px] text-green-500">Claimed ✓</span>}
          {showGo && (
            <Link
              to={quest.cta!.href as any}
              className="px-2 py-1 bg-muted hover:bg-foreground/10 text-foreground text-[10px] rounded font-medium whitespace-nowrap"
            >
              {quest.cta!.label} →
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Tour progress ─────────────────────────────────────────────────────

function TourProgress({ quests }: { quests: Quest[] }) {
  const steps = quests.filter(isTourStep);
  const done = steps.filter(isDone).length;
  const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
  const grand = quests.find((q) => q.id === GRAND_TOUR_ID);

  return (
    <div className="bg-card rounded-lg p-3 border border-border">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium text-foreground">Feature Tour</span>
        <span className="text-muted-foreground tabular-nums">
          {done}/{steps.length}
        </span>
      </div>
      <div className="h-2 bg-muted rounded-full overflow-hidden mt-2">
        <div
          className="h-full rounded-full bg-cyan-500 transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-[11px] text-muted-foreground mt-2">
        {grand?.claimed
          ? 'Grand Tour complete. You have tried every part of LOAR.'
          : `Try every feature once. Finish them all for a ${grand?.loarReward ?? 250}-credit Grand Tour bonus.`}
      </p>
    </div>
  );
}

// ── Affiliate Section ─────────────────────────────────────────────────

function AffiliateSection() {
  const { data: affiliate, isLoading } = useQuery({
    queryKey: ['affiliateCode'],
    queryFn: () => trpcClient.quests.getAffiliateCode.query(),
  });

  const { data: leaderboard } = useQuery({
    queryKey: ['affiliateLeaderboard'],
    queryFn: () => trpcClient.quests.affiliateLeaderboard.query({ limit: 5 }),
  });

  if (isLoading) return <div className="text-xs text-muted-foreground py-2">Loading...</div>;
  if (!affiliate) return null;

  return (
    <div className="space-y-3">
      <div className="bg-card rounded-lg p-3">
        <div className="text-sm font-medium text-foreground mb-1">Your Referral Link</div>
        <p className="text-xs text-muted-foreground mb-2">
          Earn <span className="text-violet-400 font-bold">100 credits</span> per friend who joins
          and makes a purchase. They get <span className="text-violet-400 font-bold">50</span> right
          away.
        </p>
        <div className="flex items-center gap-2">
          <input
            readOnly
            value={affiliate.link}
            aria-label="Referral link"
            className="flex-1 bg-muted text-foreground/80 text-xs px-2 py-1.5 rounded border border-border font-mono"
          />
          <button
            onClick={() => {
              navigator.clipboard.writeText(affiliate.link);
              toast.success('Referral link copied!');
            }}
            className="px-3 py-1.5 bg-violet-600 hover:bg-violet-500 text-white text-xs rounded font-medium"
          >
            Copy
          </button>
        </div>
        <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground flex-wrap">
          <span>
            Code: <span className="text-foreground font-mono">{affiliate.code}</span>
          </span>
          <span>
            Referrals: <span className="text-foreground">{affiliate.totalReferrals}</span>
          </span>
          <span>
            Earned: <span className="text-violet-400">{affiliate.totalEarned}</span>
          </span>
        </div>
      </div>

      {leaderboard && leaderboard.length > 0 && (
        <div>
          <div className="text-xs text-muted-foreground font-medium mb-1.5 uppercase tracking-wider">
            Top Referrers
          </div>
          <div className="space-y-1">
            {leaderboard.map(
              (entry: {
                rank: number;
                userId: string;
                totalReferrals: number;
                totalEarned: number;
              }) => (
                <div
                  key={entry.rank}
                  className="flex items-center justify-between bg-card/50 rounded px-2 py-1 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-5 text-center font-bold text-muted-foreground">
                      #{entry.rank}
                    </span>
                    <span className="text-foreground/80 font-mono">{entry.userId}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-muted-foreground">{entry.totalReferrals} refs</span>
                    <span className="text-violet-400 font-bold">{entry.totalEarned}</span>
                  </div>
                </div>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Compact (dashboard sidebar) ───────────────────────────────────────

function CompactQuests() {
  const { quests, isLoading, claim } = useQuests();
  const claimingId = claim.isPending ? (claim.variables ?? null) : null;

  if (isLoading) {
    return <div className="text-center text-muted-foreground py-4 text-sm">Loading quests...</div>;
  }

  const claimable = quests.filter((q) => q.isClaimable);
  const claimableTotal = claimable.reduce((s, q) => s + q.loarReward, 0);
  // Next steps: unfinished tour steps that have somewhere to go, in catalog order.
  const next = quests.filter((q) => isTourStep(q) && !isDone(q) && q.cta).slice(0, 3);
  const shown = [...claimable.slice(0, 3), ...next].slice(0, 4);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-foreground">Quests</h2>
        {claimable.length > 0 && (
          <span className="text-violet-400 text-xs font-bold">
            {claimable.length} to claim · +{claimableTotal}
          </span>
        )}
      </div>
      <TourProgress quests={quests} />
      <div className="space-y-2">
        {shown.map((q) => (
          <QuestCard
            key={q.id}
            quest={q}
            onClaim={(id) => claim.mutate(id)}
            claimingId={claimingId}
          />
        ))}
      </div>
      <Link to="/quests" className="block text-center text-xs text-primary hover:underline py-1">
        See all quests →
      </Link>
    </div>
  );
}

// ── Full (/quests page) ───────────────────────────────────────────────

function FullQuests() {
  const { quests, isLoading, claim } = useQuests();
  const [activeCategory, setActiveCategory] = useState<string>('feature_tour');
  const [showAffiliate, setShowAffiliate] = useState(false);
  const claimingId = claim.isPending ? (claim.variables ?? null) : null;

  const categories = ['feature_tour', 'onboarding', 'engagement', 'social', 'power_user'];
  const claimableCount = quests.filter((q) => q.isClaimable).length;
  const totalEarnable = quests
    .filter((q) => q.isClaimable)
    .reduce((sum, q) => sum + q.loarReward, 0);

  const inCategory = quests.filter((q) => q.category === activeCategory);
  const card = (q: Quest) => (
    <QuestCard key={q.id} quest={q} onClaim={(id) => claim.mutate(id)} claimingId={claimingId} />
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Quests & Rewards</h1>
          <p className="text-sm text-muted-foreground">
            Try every part of LOAR and earn credits as you go.
          </p>
        </div>
        {claimableCount > 0 && (
          <div className="text-right">
            <div className="text-violet-400 text-sm font-bold">{claimableCount} claimable</div>
            <div className="text-xs text-muted-foreground">+{totalEarnable} credits</div>
          </div>
        )}
      </div>

      {!isLoading && <TourProgress quests={quests} />}

      <div className="flex items-center gap-1 flex-wrap" role="tablist">
        {categories.map((cat) => {
          const catCount = quests.filter((q) => q.category === cat && q.isClaimable).length;
          return (
            <button
              key={cat}
              role="tab"
              aria-selected={activeCategory === cat}
              onClick={() => setActiveCategory(cat)}
              className={`px-2 py-1 rounded text-xs flex items-center gap-1 ${
                activeCategory === cat
                  ? 'bg-violet-600 text-white'
                  : 'bg-muted text-muted-foreground hover:bg-foreground/10'
              }`}
            >
              {categoryLabels[cat]}
              {catCount > 0 && (
                <span className="bg-violet-500 text-white text-[9px] w-4 h-4 rounded-full flex items-center justify-center">
                  {catCount}
                </span>
              )}
            </button>
          );
        })}
        <button
          onClick={() => setShowAffiliate(!showAffiliate)}
          className={`px-2 py-1 rounded text-xs ml-auto ${
            showAffiliate
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground hover:bg-foreground/10'
          }`}
        >
          Affiliate Program
        </button>
      </div>

      {showAffiliate && <AffiliateSection />}

      {isLoading ? (
        <div className="text-center text-muted-foreground py-8">Loading quests...</div>
      ) : activeCategory === 'feature_tour' ? (
        <div className="space-y-5">
          {TRACK_ORDER.map((track) => {
            const items = inCategory.filter((q) => q.track === track);
            if (items.length === 0) return null;
            const doneCount = items.filter(isDone).length;
            return (
              <section key={track}>
                <div className="flex items-center justify-between mb-1.5">
                  <h2 className="text-xs uppercase tracking-wider text-muted-foreground font-medium">
                    {trackLabels[track]}
                  </h2>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {doneCount}/{items.length}
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">{items.map(card)}</div>
              </section>
            );
          })}
          {inCategory
            .filter((q) => !q.track)
            .map((q) => (
              <section key={q.id}>
                <h2 className="text-xs uppercase tracking-wider text-muted-foreground font-medium mb-1.5">
                  Finale
                </h2>
                {card(q)}
              </section>
            ))}
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {inCategory.map(card)}
          {inCategory.length === 0 && (
            <div className="text-center text-muted-foreground py-4 text-sm">
              No quests in this category
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────

export function QuestsPanel({ variant = 'compact' }: { variant?: 'compact' | 'full' }) {
  return variant === 'full' ? <FullQuests /> : <CompactQuests />;
}
