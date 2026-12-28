/**
 * Effects grid for the Create console: one-click templates ("photo in,
 * effect out"). Purely presentational — the console decides what picking
 * an effect does (fill prompt + model).
 */
import { useState } from 'react';
import { ChevronDown, Film, ImageIcon, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  EFFECT_CATEGORIES,
  EFFECT_TEMPLATES,
  type EffectCategory,
  type EffectTemplate,
} from '@/lib/effect-templates';

/** Cards shown before "Show all": 3 rows of 2 on phones, 2 rows of 5 above that. */
const COLLAPSED_PHONE = 6;
const COLLAPSED = 10;

export function EffectsGallery({
  onPick,
  activeId,
  disabled,
}: {
  onPick: (effect: EffectTemplate) => void;
  activeId?: string | null;
  disabled?: boolean;
}) {
  const [category, setCategory] = useState<EffectCategory | 'all'>('all');
  const [expanded, setExpanded] = useState(false);
  const items =
    category === 'all' ? EFFECT_TEMPLATES : EFFECT_TEMPLATES.filter((t) => t.category === category);
  const canExpand = items.length > COLLAPSED;

  return (
    <section aria-label="Effects" className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
          <Sparkles className="h-3 w-3" /> Effects
        </span>
        {[{ id: 'all' as const, label: 'All' }, ...EFFECT_CATEGORIES].map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={category === c.id}
            onClick={() => setCategory(c.id)}
            className={cn(
              'rounded-full px-2.5 py-0.5 text-[11px] transition-colors',
              category === c.id
                ? 'bg-foreground text-background'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* A wrapping grid, not a scroller: overflow-x also clips vertically, which cut off
          the selected ring and the hover lift. */}
      <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-5">
        {items.map((t, i) => (
          <EffectCard
            key={t.id}
            effect={t}
            active={activeId === t.id}
            disabled={disabled}
            onPick={onPick}
            className={cn(
              canExpand &&
                !expanded &&
                activeId !== t.id &&
                (i >= COLLAPSED ? 'hidden' : i >= COLLAPSED_PHONE && 'hidden sm:flex')
            )}
          />
        ))}
      </div>

      {canExpand && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 rounded-full py-1 text-xs font-medium text-primary hover:underline"
        >
          {expanded ? 'Show fewer effects' : `Show all ${items.length} effects`}
          <ChevronDown
            className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-180')}
          />
        </button>
      )}
    </section>
  );
}

function EffectCard({
  effect,
  active,
  disabled,
  onPick,
  className,
}: {
  effect: EffectTemplate;
  active: boolean;
  disabled?: boolean;
  onPick: (effect: EffectTemplate) => void;
  className?: string;
}) {
  const [previewFailed, setPreviewFailed] = useState(false);

  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={() => onPick(effect)}
      title={`${effect.blurb} — works on your photo`}
      className={cn(
        'group relative flex aspect-[16/10] min-w-0 flex-col justify-end overflow-hidden rounded-xl border border-border/60 bg-gradient-to-br p-2 text-left transition-all',
        'hover:-translate-y-0.5 hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50',
        effect.gradient,
        active && 'ring-2 ring-primary',
        className
      )}
    >
      {!previewFailed && (
        <img
          src={effect.image}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-110"
          onError={() => setPreviewFailed(true)}
        />
      )}
      <span className="absolute right-1.5 top-1.5 z-[2] rounded-full bg-black/50 p-1 text-white/90 shadow-sm">
        {effect.mode === 'video' ? <Film className="h-3 w-3" /> : <ImageIcon className="h-3 w-3" />}
      </span>
      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] bg-gradient-to-t from-black/85 via-black/50 to-transparent px-2 pb-2 pt-8">
        <span className="block text-xs font-semibold leading-tight text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.85)]">
          {effect.name}
        </span>
        <span className="line-clamp-2 text-[10px] leading-snug text-white/85 drop-shadow-[0_1px_1px_rgba(0,0,0,0.85)]">
          {effect.blurb}
        </span>
      </span>
    </button>
  );
}
