/**
 * Effects strip for the Create console: one-click templates ("photo in,
 * effect out"). Purely presentational — the console decides what picking
 * an effect does (attach photo, fill prompt + model).
 */
import { useState } from 'react';
import { Film, ImageIcon, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  EFFECT_CATEGORIES,
  EFFECT_TEMPLATES,
  type EffectCategory,
  type EffectTemplate,
} from '@/lib/effect-templates';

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
  const items =
    category === 'all' ? EFFECT_TEMPLATES : EFFECT_TEMPLATES.filter((t) => t.category === category);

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

      <div className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1">
        {items.map((t) => (
          <EffectCard
            key={t.id}
            effect={t}
            active={activeId === t.id}
            disabled={disabled}
            onPick={onPick}
          />
        ))}
      </div>
    </section>
  );
}

function EffectCard({
  effect,
  active,
  disabled,
  onPick,
}: {
  effect: EffectTemplate;
  active: boolean;
  disabled?: boolean;
  onPick: (effect: EffectTemplate) => void;
}) {
  const [previewFailed, setPreviewFailed] = useState(false);

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onPick(effect)}
      title={`${effect.blurb} — pick a photo to start`}
      className={cn(
        'group relative flex h-24 w-32 shrink-0 snap-start flex-col justify-end overflow-hidden rounded-xl border border-border/60 bg-gradient-to-br p-2 text-left transition-all',
        'hover:-translate-y-0.5 hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50',
        effect.gradient,
        active && 'ring-2 ring-primary'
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
        <span className="block truncate text-[10px] text-white/85 drop-shadow-[0_1px_1px_rgba(0,0,0,0.85)]">
          {effect.blurb}
        </span>
      </span>
    </button>
  );
}
