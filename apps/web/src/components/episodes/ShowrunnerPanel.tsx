/**
 * AI showrunner, shown above the script box while the admin switch is on:
 * finds plot holes in the universe's canon, writes an episode script, and
 * rewrites scenes that contradict canon. The result lands in the script box
 * for the creator to edit; nothing here generates video.
 */
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertCircle, BookOpenCheck, Clapperboard, Loader2, SearchCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { trpcClient } from '@/utils/trpc';

interface ShowrunnerPanelProps {
  universeId: string;
  clipDurationSec: number;
  /** The scenes now in the script box. */
  scenes: string[];
  /** `title` is only set when a new episode was written. */
  onScript: (script: string, title?: string) => void;
}

type Review = Awaited<ReturnType<typeof trpcClient.showrunner.reviewScript.mutate>>;

/** A rewrite can introduce a new conflict, so the fixed script is read again. */
const MAX_REVIEWS = 2;
const MAX_REVIEW_SCENES = 60;
const SCENE_COUNTS = [2, 3, 4, 6, 8, 12];

function coverageNote({ read, omitted }: { read: number; omitted: number }): string {
  const checked = `Read ${read} canon ${read === 1 ? 'entry' : 'entries'}.`;
  return omitted > 0 ? `${checked} ${omitted} didn't fit and were not checked.` : checked;
}

export function ShowrunnerPanel({
  universeId,
  clipDurationSec,
  scenes,
  onScript,
}: ShowrunnerPanelProps) {
  const [premise, setPremise] = useState('');
  const [sceneCount, setSceneCount] = useState(4);
  const [step, setStep] = useState<string | null>(null);
  const [logline, setLogline] = useState<string | null>(null);
  const [fixes, setFixes] = useState<Review['fixes']>([]);
  const [outcome, setOutcome] = useState<string | null>(null);

  const { data: story } = useQuery({
    queryKey: ['showrunner-story', universeId],
    queryFn: () => trpcClient.showrunner.storySoFar.query({ universeId }),
  });

  const plotHoles = useMutation({
    mutationFn: () => trpcClient.showrunner.findPlotHoles.mutate({ universeId }),
  });

  async function reviewUntilClean(initial: string[]): Promise<string[]> {
    let current = initial;
    let last: Review | null = null;
    const all: Review['fixes'] = [];
    for (let round = 0; round < MAX_REVIEWS; round++) {
      setStep(round === 0 ? 'Checking the script against canon…' : 'Checking the rewrite…');
      last = await trpcClient.showrunner.reviewScript.mutate({ universeId, scenes: current });
      current = last.scenes;
      all.push(...last.fixes);
      setFixes([...all]);
      onScript(current.join('\n\n'));
      if (last.fixes.length === 0) break;
    }
    if (last) {
      const result =
        last.read === 0
          ? 'This universe has no written canon to check against yet.'
          : last.fixes.length > 0
            ? 'The last rewrite was not checked again. Read it through before generating.'
            : all.length > 0
              ? 'All conflicts found were fixed.'
              : 'No conflicts with canon found.';
      setOutcome(last.read === 0 ? result : `${result} ${coverageNote(last)}`);
    }
    return current;
  }

  const reset = () => {
    setFixes([]);
    setOutcome(null);
  };

  const write = useMutation({
    mutationFn: async (idea: string) => {
      reset();
      check.reset();
      setLogline(null);
      setStep('Writing the episode…');
      const draft = await trpcClient.showrunner.writeEpisode.mutate({
        universeId,
        premise: idea,
        sceneCount,
        clipDurationSec,
      });
      setLogline(draft.logline);
      // Kept even if the review below fails.
      onScript(draft.scenes.join('\n\n'), draft.title);
      await reviewUntilClean(draft.scenes);
    },
    onSettled: () => setStep(null),
  });

  const check = useMutation({
    mutationFn: async () => {
      reset();
      write.reset();
      await reviewUntilClean(scenes);
    },
    onSettled: () => setStep(null),
  });

  const busy = write.isPending || check.isPending || plotHoles.isPending;
  const error = (write.error ?? check.error ?? plotHoles.error) as Error | null;

  return (
    <section
      aria-label="AI showrunner"
      className="space-y-3 rounded-lg border border-violet-500/30 bg-violet-500/5 p-4"
    >
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Clapperboard className="h-4 w-4 text-violet-400" /> AI showrunner
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Writes a script that fits your canon. You can edit it before any video is made.
        </p>
      </div>

      {story && story.openThreads.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-foreground/80">
            Story so far: {story.openThreads.length} open{' '}
            {story.openThreads.length === 1 ? 'thread' : 'threads'}
          </summary>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-muted-foreground">
            {story.openThreads.map((thread) => (
              <li key={thread}>{thread}</li>
            ))}
          </ul>
        </details>
      )}

      <div>
        <label htmlFor="showrunner-premise" className="mb-1 block text-xs text-muted-foreground">
          Premise (optional)
        </label>
        <textarea
          id="showrunner-premise"
          value={premise}
          onChange={(e) => setPremise(e.target.value)}
          maxLength={2000}
          rows={2}
          placeholder="Leave empty to let it choose from your canon"
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500/60"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Scenes
          <select
            value={sceneCount}
            onChange={(e) => setSceneCount(Number(e.target.value))}
            className="h-8 rounded-md border border-border bg-muted px-2 text-foreground"
          >
            {SCENE_COUNTS.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <Button
          size="sm"
          className="gap-1.5 bg-violet-600 text-white hover:bg-violet-500"
          disabled={busy}
          onClick={() => write.mutate(premise)}
        >
          <Clapperboard className="h-3.5 w-3.5" /> Write script
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          disabled={busy}
          onClick={() => plotHoles.mutate()}
        >
          <SearchCheck className="h-3.5 w-3.5" /> Find plot holes
        </Button>
        {scenes.length > 0 && scenes.length <= MAX_REVIEW_SCENES && (
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            disabled={busy}
            onClick={() => check.mutate()}
          >
            <BookOpenCheck className="h-3.5 w-3.5" /> Fix script to match canon
          </Button>
        )}
      </div>

      <div aria-live="polite" className="space-y-2 text-xs empty:hidden">
        {(step || plotHoles.isPending) && (
          <p className="flex items-center gap-2 text-foreground/80">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
            {step ?? 'Reading your canon for contradictions…'}
          </p>
        )}
        {error && (
          <p className="flex items-start gap-2 text-red-400">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {error.message}
            {write.error && logline ? ' The script was written but not checked against canon.' : ''}
          </p>
        )}
        {logline && <p className="text-foreground/80">{logline}</p>}
        {fixes.map((fix, i) => (
          <details key={i} className="rounded-md border border-border bg-muted/40 p-2.5">
            <summary className="cursor-pointer text-foreground/90">
              Scene {fix.scene} fixed: {fix.problem}
            </summary>
            <p className="mt-1.5 text-muted-foreground">
              {fix.canon.title}: “{fix.canon.quote}”
            </p>
            <p className="mt-1.5 text-muted-foreground">
              <span className="text-foreground/80">Before:</span> {fix.before}
            </p>
            <p className="mt-1.5 text-muted-foreground">
              <span className="text-foreground/80">After:</span> {fix.after}
            </p>
          </details>
        ))}
        {outcome && <p className="text-muted-foreground">{outcome}</p>}
      </div>

      {plotHoles.data && !plotHoles.isPending && (
        <div className="space-y-2 text-xs">
          <p className="text-muted-foreground">
            {plotHoles.data.read < 2
              ? 'Add more wiki entries first: there is not enough canon to compare.'
              : `${plotHoles.data.issues.length === 0 ? 'No contradictions found. ' : ''}${coverageNote(plotHoles.data)}`}
          </p>
          {plotHoles.data.issues.map((issue, i) => (
            <div key={i} className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3">
              <p className="font-medium text-foreground/90">{issue.problem}</p>
              {issue.quotes.map((q, j) => (
                <p key={j} className="text-muted-foreground">
                  {q.title}: “{q.quote}”
                </p>
              ))}
              <p className="text-foreground/80">Episode idea: {issue.episodeIdea}</p>
              <Button
                size="sm"
                variant="outline"
                className="h-7"
                disabled={busy}
                onClick={() => {
                  const idea = `Resolve this contradiction inside the story: ${issue.problem}\n${issue.episodeIdea}`;
                  setPremise(idea);
                  write.mutate(idea);
                }}
              >
                Write this episode
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
