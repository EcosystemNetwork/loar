/**
 * DailyCheckin — Daily streak widget with escalating credits rewards.
 *
 * Dopamine loop: check in every day to keep your streak alive and
 * earn progressively larger credit rewards. Day 7 pays 150 credits.
 * Missing a day resets the streak to Day 1.
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { toast } from 'sonner';
import { useState } from 'react';
import { LoarIcon, type LoarIconName } from '@/components/loar-icons';

const DAY_LABELS = ['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5', 'Day 6', 'Day 7'];
const DAY_REWARDS = [5, 10, 20, 35, 50, 75, 150];
const DAY_ICON_NAMES: LoarIconName[] = [
  'seedling',
  'bolt',
  'flame',
  'explosion',
  'glowing-star',
  'gem',
  'crown',
];

export function DailyCheckin() {
  const queryClient = useQueryClient();
  const [claimed, setClaimed] = useState(false);

  const { data: status, isLoading } = useQuery({
    queryKey: ['checkinStatus'],
    queryFn: () => trpcClient.quests.getCheckinStatus.query(),
    refetchOnWindowFocus: true,
  });

  const checkinMutation = useMutation({
    mutationFn: () => trpcClient.quests.dailyCheckin.mutate(),
    onSuccess: (data) => {
      setClaimed(true);
      toast.success(`+${data.reward} credits claimed! Day ${data.currentStreak} streak!`, {
        description:
          data.currentStreak >= 7
            ? 'MAX STREAK! Keep going for bonus rewards!'
            : `Next check-in tomorrow for +${DAY_REWARDS[Math.min(data.dayIndex + 1, 6)]} credits`,
        duration: 4000,
      });
      queryClient.invalidateQueries({ queryKey: ['checkinStatus'] });
      queryClient.invalidateQueries({ queryKey: ['creditBalance'] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Check-in failed');
    },
  });

  if (isLoading) {
    return (
      <div className="bg-card rounded-xl p-4 border border-border animate-pulse">
        <div className="h-4 bg-muted rounded w-32 mb-3" />
        <div className="flex gap-1.5 mb-3">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="flex-1 h-10 bg-muted rounded" />
          ))}
        </div>
        <div className="h-9 bg-muted rounded" />
      </div>
    );
  }

  const s = status ?? {
    currentStreak: 0,
    longestStreak: 0,
    totalCheckins: 0,
    checkedInToday: false,
    nextReward: 5,
    dayIndex: 0,
    dayRewards: DAY_REWARDS,
  };

  const alreadyClaimed = s.checkedInToday || claimed;
  const nextDayIndex = Math.min(s.currentStreak, 6);

  return (
    <div className="bg-card rounded-xl border border-border overflow-hidden">
      {/* Header */}
      <div className="px-4 pt-4 pb-3 border-b border-border">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-bold text-foreground">Daily Check-in</span>
              {s.currentStreak >= 3 && (
                <span className="text-orange-400 text-sm font-bold inline-flex items-center gap-1">
                  <LoarIcon name="flame" size={14} /> {s.currentStreak} day streak
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {alreadyClaimed
                ? 'Come back tomorrow to continue your streak!'
                : `Check in to earn +${s.nextReward} credits`}
            </p>
          </div>
          <div className="text-right">
            <div className="text-violet-400 text-lg font-black">{s.currentStreak}</div>
            <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Streak</div>
          </div>
        </div>
      </div>

      {/* 7-Day Track */}
      <div className="px-4 py-3">
        <div className="flex gap-1">
          {DAY_REWARDS.map((reward, i) => {
            const isPast = i < s.currentStreak && alreadyClaimed;
            const isCurrent =
              i === s.currentStreak - 1 && alreadyClaimed
                ? true
                : i === nextDayIndex && !alreadyClaimed;
            const isFuture = !isPast && !isCurrent;

            return (
              <div
                key={i}
                className={`flex-1 flex flex-col items-center gap-0.5 rounded-lg py-2 px-0.5 transition-all ${
                  isPast
                    ? 'bg-green-950 border border-green-800'
                    : isCurrent
                      ? alreadyClaimed
                        ? 'bg-green-950 border border-green-600'
                        : 'bg-violet-950 border border-violet-500 ring-1 ring-violet-400/30'
                      : 'bg-muted border border-border'
                }`}
              >
                <span className="text-sm leading-none flex items-center justify-center">
                  {isPast || (isCurrent && alreadyClaimed) ? (
                    <LoarIcon name="check-circle" size={16} className="text-green-400" />
                  ) : (
                    <LoarIcon name={DAY_ICON_NAMES[i]} size={16} />
                  )}
                </span>
                <span
                  className={`text-[9px] font-bold leading-none mt-1 ${
                    isPast || (isCurrent && alreadyClaimed)
                      ? 'text-green-400'
                      : isCurrent
                        ? 'text-violet-400'
                        : 'text-muted-foreground'
                  }`}
                >
                  +{reward}
                </span>
                <span
                  className={`text-[8px] leading-none ${
                    isFuture ? 'text-muted-foreground/70' : 'text-muted-foreground'
                  }`}
                >
                  D{i + 1}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* CTA */}
      <div className="px-4 pb-4">
        {alreadyClaimed ? (
          <div className="w-full py-2 rounded-lg bg-green-900/40 border border-green-800 text-green-400 text-sm font-medium text-center">
            <span className="inline-flex items-center gap-1">
              <LoarIcon name="check" size={14} /> Checked in today
            </span>
          </div>
        ) : (
          <button
            onClick={() => checkinMutation.mutate()}
            disabled={checkinMutation.isPending}
            className="w-full py-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-bold transition-all active:scale-95 disabled:opacity-50 relative overflow-hidden"
          >
            <span className="relative z-10">
              {checkinMutation.isPending ? 'Claiming...' : `Claim +${s.nextReward} credits`}
            </span>
            {!checkinMutation.isPending && (
              <span className="absolute inset-0 bg-gradient-to-r from-transparent via-white/10 to-transparent animate-[shimmer_2s_infinite]" />
            )}
          </button>
        )}
        <div className="flex items-center justify-between mt-2 text-[10px] text-muted-foreground/70">
          <span>Total check-ins: {s.totalCheckins}</span>
          <span>Best streak: {s.longestStreak}</span>
        </div>
      </div>
    </div>
  );
}
