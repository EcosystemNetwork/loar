/**
 * Filter pills — the one filter control style across Discover, Market and
 * other browse pages. Active state is an amber tint (not a solid fill) so the
 * page's single filled primary button stays the loudest thing on screen.
 *
 * `FilterBar` lays groups out in ONE horizontally scrollable row so filters
 * never wrap into a wall of buttons on mobile.
 */
import * as React from 'react';
import { cn } from '@/lib/utils';

export const FilterPill = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }
>(({ active = false, className, children, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    aria-pressed={active}
    className={cn(
      'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-[13px] font-medium transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      '[&_svg]:size-3.5 [&_svg]:shrink-0',
      active
        ? 'border-primary/40 bg-primary/15 text-primary'
        : 'border-border bg-transparent text-muted-foreground hover:border-foreground/20 hover:text-foreground',
      className
    )}
    {...props}
  >
    {children}
  </button>
));
FilterPill.displayName = 'FilterPill';

/** A labelled cluster of pills inside a FilterBar. */
export function FilterGroup({
  label,
  children,
  className,
}: {
  label?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn('flex shrink-0 items-center gap-1.5', className)}
    >
      {label && (
        <span className="mr-1 text-xs font-medium uppercase tracking-wider text-muted-foreground/70">
          {label}
        </span>
      )}
      {children}
    </div>
  );
}

/** Single-row, horizontally scrollable container with dividers between groups. */
export function FilterBar({
  children,
  trailing,
  className,
}: {
  children: React.ReactNode;
  /** Pinned at the row end (e.g. a "Clear" link); not part of the scroll area. */
  trailing?: React.ReactNode;
  className?: string;
}) {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <div className="-mx-4 flex min-w-0 flex-1 items-center gap-4 overflow-x-auto px-4 pb-1 scrollbar-none sm:mx-0 sm:px-0">
        {items.map((child, i) => (
          <React.Fragment key={i}>
            {i > 0 && <span aria-hidden className="h-5 w-px shrink-0 bg-border" />}
            {child}
          </React.Fragment>
        ))}
      </div>
      {trailing && <div className="shrink-0">{trailing}</div>}
    </div>
  );
}
