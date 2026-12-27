/**
 * LOAR wordmark: the amber swoosh mark beside a serif "LOAR". Replaces the
 * old purple raster wordmark so the brand follows the amber palette.
 *
 * The mark is a real <img alt="LOAR"> (e2e tests and screen readers find the
 * logo by it); the text is aria-hidden so the name isn't read twice. Pass
 * `decorative` where another logo already labels the page (e.g. the footer).
 */
import { cn } from '@/lib/utils';

const SIZES = {
  sm: { mark: 'h-5 w-8', text: 'text-xl' },
  md: { mark: 'h-6 w-[38px]', text: 'text-[26px]' },
  lg: { mark: 'h-9 w-[57px]', text: 'text-4xl' },
} as const;

export function LoarLogo({
  size = 'md',
  decorative = false,
  markOnly = false,
  className,
}: {
  size?: keyof typeof SIZES;
  decorative?: boolean;
  /** Just the swoosh, for the collapsed sidebar rail. */
  markOnly?: boolean;
  className?: string;
}) {
  const s = SIZES[size];
  return (
    <span className={cn('inline-flex items-center gap-2 select-none', className)}>
      <img
        src="/loar-mark-amber.png"
        alt={decorative ? '' : 'LOAR'}
        width={92}
        height={58}
        draggable={false}
        className={cn('shrink-0 object-contain', s.mark)}
      />
      {!markOnly && (
        <span
          aria-hidden="true"
          className={cn(
            'font-lore font-semibold leading-none tracking-[-0.01em] text-foreground',
            s.text
          )}
        >
          LOAR
        </span>
      )}
    </span>
  );
}
