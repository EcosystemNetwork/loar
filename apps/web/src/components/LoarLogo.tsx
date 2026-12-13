/**
 * LOAR wordmark: the swoosh mark (tinted with the theme primary via CSS mask)
 * beside a serif "LOAR". Replaces the old purple raster wordmark so the brand
 * follows the amber palette in both themes.
 */
import { cn } from '@/lib/utils';

const SIZES = {
  sm: { mark: 'h-5 w-8', text: 'text-xl' },
  md: { mark: 'h-6 w-[38px]', text: 'text-[26px]' },
  lg: { mark: 'h-9 w-[57px]', text: 'text-4xl' },
} as const;

export function LoarLogo({
  size = 'md',
  className,
}: {
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const s = SIZES[size];
  return (
    <span className={cn('inline-flex items-center gap-2 select-none', className)}>
      <span
        aria-hidden="true"
        className={cn('shrink-0 bg-primary', s.mark)}
        style={{
          maskImage: 'url(/loar-mark.png)',
          WebkitMaskImage: 'url(/loar-mark.png)',
          maskSize: 'contain',
          WebkitMaskSize: 'contain',
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
          maskPosition: 'center',
          WebkitMaskPosition: 'center',
        }}
      />
      <span
        className={cn(
          'font-lore font-semibold leading-none tracking-[-0.01em] text-foreground',
          s.text
        )}
      >
        LOAR
      </span>
    </span>
  );
}
