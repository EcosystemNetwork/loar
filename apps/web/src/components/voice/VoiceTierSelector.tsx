import { cn } from '@/lib/utils';

export type VoiceTier = 'standard' | 'pro';

export function VoiceTierSelector({
  value,
  onChange,
  standardCredits,
  proCredits,
  deepgramAvailable,
  elevenLabsAvailable,
}: {
  value: VoiceTier;
  onChange: (tier: VoiceTier) => void;
  standardCredits?: number;
  proCredits?: number;
  deepgramAvailable?: boolean;
  elevenLabsAvailable?: boolean;
}) {
  const saved =
    typeof standardCredits === 'number' && typeof proCredits === 'number'
      ? Math.max(0, proCredits - standardCredits)
      : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex flex-wrap gap-0.5 rounded-xl bg-muted/50 p-0.5">
        <button
          type="button"
          onClick={() => onChange('standard')}
          disabled={deepgramAvailable === false && elevenLabsAvailable === true}
          className={cn(
            'rounded-[10px] px-3 py-1.5 text-xs font-medium transition-colors',
            value === 'standard'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
          title="Deepgram Aura — lower credit cost"
        >
          Standard
          {typeof standardCredits === 'number' ? ` · ${standardCredits} cr` : ''}
        </button>
        <button
          type="button"
          onClick={() => onChange('pro')}
          disabled={elevenLabsAvailable === false}
          className={cn(
            'rounded-[10px] px-3 py-1.5 text-xs font-medium transition-colors',
            value === 'pro'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
          title="ElevenLabs Pro Voice"
        >
          Pro Voice
          {typeof proCredits === 'number' ? ` · ${proCredits} cr` : ''}
        </button>
      </div>
      {saved !== null && saved > 0 && value === 'standard' && (
        <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
          Saves {saved} credit{saved === 1 ? '' : 's'} vs Pro Voice
        </span>
      )}
    </div>
  );
}
