/** Shortlist for roster universes: the add button, the floating tray and the side-by-side quote. */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, Copy, Plus, Scale, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SmartImage } from '@/components/SmartImage';
import { cn } from '@/lib/utils';
import {
  DEFAULT_PICK,
  formatDollars,
  quoteAmount,
  quoteBrief,
  type QuotePick,
  type RosterEntry,
} from './roster';
import { SHORTLIST_MAX, useShortlist } from './useRoster';

export function ShortlistButton({
  universeAddress,
  id,
  name,
  compact,
}: {
  universeAddress: string;
  id: string;
  name: string;
  /** Icon only, for use over a photo. */
  compact?: boolean;
}) {
  const { ids, toggle } = useShortlist(universeAddress);
  const on = ids.includes(id);
  const Icon = on ? Check : Plus;
  return (
    <Button
      type="button"
      size={compact ? 'icon' : 'sm'}
      variant={on ? 'default' : compact ? 'secondary' : 'outline'}
      className={cn(
        compact && 'h-9 w-9',
        compact && !on && 'bg-black/70 text-white hover:bg-black/85'
      )}
      aria-pressed={on}
      aria-label={on ? `Remove ${name} from shortlist` : `Add ${name} to shortlist`}
      onClick={() => {
        if (!toggle(id)) toast.info(`The shortlist holds ${SHORTLIST_MAX}. Remove someone first.`);
      }}
    >
      <Icon className={cn('h-4 w-4', !compact && 'mr-2')} aria-hidden="true" />
      {!compact && (on ? 'Shortlisted' : 'Shortlist')}
    </Button>
  );
}

export function ShortlistTray({
  universeAddress,
  entries,
  spacer,
}: {
  universeAddress: string;
  entries: RosterEntry[];
  /** Leaves room under the last row when the tray sits at the end of the page. */
  spacer?: boolean;
}) {
  const { ids, toggle, clear } = useShortlist(universeAddress);
  const [open, setOpen] = useState(false);
  const [picks, setPicks] = useState<Record<string, QuotePick>>({});
  // Ids of creators since removed from the universe simply don't resolve.
  const picked = ids.flatMap((id) => entries.find((e) => e.entity.id === id) ?? []);
  if (picked.length === 0) return null;

  const pickFor = (id: string) => picks[id] ?? DEFAULT_PICK;
  const setPick = (id: string, patch: Partial<QuotePick>) =>
    setPicks((p) => ({ ...p, [id]: { ...(p[id] ?? DEFAULT_PICK), ...patch } }));
  const total = picked.reduce((sum, e) => sum + quoteAmount(e, pickFor(e.entity.id)), 0);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        quoteBrief(picked, picks, (id) => `${window.location.origin}/wiki/entity/${id}`)
      );
      toast.success('Brief copied');
    } catch {
      toast.error('Could not copy');
    }
  };

  return (
    <>
      {spacer && <div className="h-20" aria-hidden="true" />}
      <div
        role="region"
        aria-label="Creator shortlist"
        className="fixed inset-x-0 bottom-20 z-40 mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-3 rounded-full border bg-card py-2 pl-3 pr-2 shadow-2xl md:bottom-5"
      >
        <div className="flex -space-x-2">
          {picked.map((e) => (
            <span
              key={e.entity.id}
              className="relative block h-8 w-8 overflow-hidden rounded-full border-2 border-card bg-muted"
            >
              <SmartImage
                src={e.entity.imageUrl}
                resizeStorage
                sizes="32px"
                alt={e.entity.name}
                className="absolute inset-0 h-full w-full [&_img]:object-top"
              />
            </span>
          ))}
        </div>
        <Button size="sm" className="rounded-full" onClick={() => setOpen(true)}>
          <Scale className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Compare {picked.length}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="h-8 w-8 rounded-full"
          aria-label="Clear shortlist"
          onClick={clear}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[90vh] max-w-[95vw] flex-col sm:max-w-6xl">
          <DialogHeader>
            <DialogTitle>Compare creators</DialogTitle>
            <DialogDescription>
              Pick a deliverable and quantity for each. Totals use rate-card estimates in USD and
              leave out paid usage.
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 gap-3 overflow-auto pb-2">
            {picked.map((e) => {
              const { entity } = e;
              const pick = pickFor(entity.id);
              return (
                <article
                  key={entity.id}
                  className="flex w-56 shrink-0 flex-col overflow-hidden rounded-xl border bg-muted/20"
                >
                  <div className="relative aspect-[4/3] shrink-0 bg-muted">
                    <SmartImage
                      src={entity.imageUrl}
                      resizeStorage
                      sizes="224px"
                      alt={entity.name}
                      className="absolute inset-0 h-full w-full [&_img]:object-top"
                    />
                    <Button
                      size="icon"
                      variant="secondary"
                      className="absolute right-2 top-2 h-8 w-8 bg-black/60"
                      aria-label={`Remove ${entity.name}`}
                      onClick={() => toggle(entity.id)}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="flex flex-1 flex-col gap-3 p-3 text-sm">
                    <div>
                      <Link
                        to="/wiki/entity/$id"
                        params={{ id: entity.id }}
                        className="font-semibold hover:text-primary"
                        onClick={() => setOpen(false)}
                      >
                        {entity.name}
                      </Link>
                      <p className="text-xs text-primary">{e.niche}</p>
                    </div>
                    <dl className="space-y-1.5 text-xs">
                      <div>
                        <dt className="text-muted-foreground">Based in</dt>
                        <dd>{e.home || 'Not listed'}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Platforms</dt>
                        <dd>{e.platforms.join(', ') || 'Not listed'}</dd>
                      </div>
                    </dl>
                    {e.priced.length > 0 ? (
                      <div className="mt-auto space-y-2">
                        <select
                          aria-label={`Deliverable for ${entity.name}`}
                          value={pick.line}
                          onChange={(ev) => setPick(entity.id, { line: Number(ev.target.value) })}
                          className="h-9 w-full rounded-md border truncate bg-background pl-2 pr-6 text-xs"
                        >
                          {e.priced.map((l, i) => (
                            <option key={l.label} value={i}>
                              {l.label} · {formatDollars(l.amount)}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center justify-between gap-2">
                          <input
                            type="number"
                            min={1}
                            max={99}
                            aria-label={`Quantity for ${entity.name}`}
                            value={pick.qty}
                            onChange={(ev) =>
                              setPick(entity.id, {
                                qty: Math.min(99, Math.max(1, Math.floor(+ev.target.value) || 1)),
                              })
                            }
                            className="h-9 w-16 rounded-md border bg-background px-2 text-sm"
                          />
                          <span className="text-base font-semibold tabular-nums">
                            {formatDollars(quoteAmount(e, pick))}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-auto text-xs text-muted-foreground">No listed price</p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p aria-live="polite">
              <span className="text-sm text-muted-foreground">Estimated total </span>
              <span className="text-2xl font-semibold tabular-nums">{formatDollars(total)}</span>
            </p>
            <Button onClick={copy}>
              <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
              Copy brief
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
