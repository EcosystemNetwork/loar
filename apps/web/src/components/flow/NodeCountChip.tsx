/**
 * Always-visible node count in the universe editor toolbar, with a short log of
 * every change, so a "nodes disappeared" report can be read off a screenshot.
 */
import { useEffect, useReducer, useRef } from 'react';
import { Hash } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export interface NodeCountChipProps {
  /** Nodes currently rendered on the ReactFlow canvas (scene/branch/root — not the trailing "add" node). */
  liveCount: number;
  /** graphData.nodeIds.length from useUniverseGraph — what the data layer currently says exists. */
  graphDataCount: number;
  isLoadingAny: boolean;
}

interface HistoryEntry {
  t: number;
  liveCount: number;
  graphDataCount: number;
  isLoadingAny: boolean;
}

const MAX_HISTORY = 25;

function formatClock(t: number): string {
  return new Date(t).toLocaleTimeString(undefined, {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function NodeCountChip({ liveCount, graphDataCount, isLoadingAny }: NodeCountChipProps) {
  const historyRef = useRef<HistoryEntry[]>([]);
  const lastRef = useRef<{ liveCount: number; isLoadingAny: boolean } | null>(null);
  // Only re-renders when a new history entry actually lands — the count/
  // loading props below already drive the chip's own re-render otherwise.
  const [, bumpHistoryVersion] = useReducer((n: number) => n + 1, 0);

  // Record a new line only on a real transition (count or loading state
  // actually changed), not on every render this component happens to get —
  // otherwise a healthy, static universe would still spam the log.
  useEffect(() => {
    const last = lastRef.current;
    if (last && last.liveCount === liveCount && last.isLoadingAny === isLoadingAny) return;
    lastRef.current = { liveCount, isLoadingAny };
    historyRef.current = [
      ...historyRef.current.slice(-(MAX_HISTORY - 1)),
      { t: Date.now(), liveCount, graphDataCount, isLoadingAny },
    ];
    bumpHistoryVersion();
  }, [liveCount, graphDataCount, isLoadingAny]);

  // Canvas hasn't caught up to the data layer yet (the graph-rebuild effect
  // in $id.tsx hasn't run since graphData last changed) — not itself a bug,
  // but worth a visual nudge while it's true.
  const catchingUp = !isLoadingAny && liveCount !== graphDataCount;
  // The specific shape both incidents had: a healthy count, then a drop to
  // fewer nodes (or zero) with no loading state in between to explain it.
  const history = historyRef.current;
  const justDropped =
    history.length >= 2 &&
    !isLoadingAny &&
    history[history.length - 1].liveCount < history[history.length - 2].liveCount;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          data-testid="node-count-chip"
          className={cn(
            'flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 bg-card/80 backdrop-blur-sm border rounded-lg text-sm transition-colors',
            justDropped
              ? 'border-red-500/50 text-red-300 animate-pulse'
              : catchingUp
                ? 'border-violet-500/40 text-violet-300'
                : 'border-zinc-700 text-zinc-300 hover:border-zinc-500 hover:text-foreground'
          )}
          title="Node count — click for a breakdown and recent history"
        >
          <Hash className="h-4 w-4" />
          {isLoadingAny ? '…' : liveCount} node{liveCount === 1 ? '' : 's'}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 p-3">
        <div className="text-sm font-medium mb-2">Node count</div>
        <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs mb-2">
          <dt className="text-muted-foreground">Live on canvas</dt>
          <dd className="text-right font-mono">{liveCount}</dd>
          <dt className="text-muted-foreground">From data source</dt>
          <dd className="text-right font-mono">{isLoadingAny ? '…' : graphDataCount}</dd>
          <dt className="text-muted-foreground">Loading</dt>
          <dd className="text-right">{isLoadingAny ? 'yes' : 'no'}</dd>
        </dl>

        {catchingUp && (
          <p className="text-xs text-violet-400 mb-2">
            Canvas ({liveCount}) hasn't caught up to the data layer ({graphDataCount}) yet.
          </p>
        )}
        {justDropped && (
          <p className="text-xs text-red-400 mb-2">
            The live count just dropped with no loading state in between — the exact shape of the
            "nodes pop up and disappear" bug. See the log below for the sequence.
          </p>
        )}

        <div className="text-xs font-medium mb-1">Recent changes</div>
        <div
          data-testid="node-count-history"
          className="space-y-0.5 max-h-40 overflow-y-auto font-mono text-[11px]"
        >
          {history.length === 0 && <div className="text-muted-foreground">no changes yet</div>}
          {history
            .slice()
            .reverse()
            .map((e, i) => {
              const prev = history[history.length - 2 - i];
              const dropped = prev && !e.isLoadingAny && e.liveCount < prev.liveCount;
              return (
                <div
                  key={e.t + '-' + i}
                  className={dropped ? 'text-red-400' : 'text-muted-foreground'}
                >
                  {`${formatClock(e.t)} — ${e.isLoadingAny ? 'loading…' : `${e.liveCount} nodes`}`}
                </div>
              );
            })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
