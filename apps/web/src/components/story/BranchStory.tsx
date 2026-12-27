/**
 * Choose what happens next. Each scene follows from canon and from the
 * viewer's earlier choices. Only the viewer sees their branches.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, Check, Copy, GitBranch, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { trpcClient } from '@/utils/trpc';
import { StoryPointSelect } from './StoryPointSelect';

type Node = Awaited<ReturnType<typeof trpcClient.showrunner.branches.query>>[number];

const CHECKS: Record<Node['check'], string> = {
  passed: 'Checked against the story so far',
  fixed: 'Corrected to match the story so far',
  unchecked: "Couldn't be checked against the story so far",
};

export function BranchStory({
  universeId,
  storyPoints,
}: {
  universeId: string;
  storyPoints: Array<{ id: string; title: string }>;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['showrunner-branches', universeId];
  const {
    data: nodes = [],
    isLoading,
    error: loadError,
  } = useQuery({
    queryKey,
    queryFn: () => trpcClient.showrunner.branches.query({ universeId }),
  });
  const [startPoint, setStartPoint] = useState(storyPoints.at(-1)!.id);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [idea, setIdea] = useState('');
  const [copied, setCopied] = useState(false);

  const next = useMutation({
    mutationFn: (choice: string | null) =>
      choice === null
        ? trpcClient.showrunner.startBranch.mutate({ universeId, startPoint })
        : trpcClient.showrunner.choose.mutate({ universeId, nodeId: currentId!, choice }),
    onSuccess: (node) => {
      queryClient.setQueryData<Node[]>(queryKey, (all = []) => [
        ...all.filter((n) => n.id !== node.id),
        node,
      ]);
      open(node.id);
    },
  });

  function open(id: string | null) {
    setCurrentId(id);
    setIdea('');
    setCopied(false);
    next.reset();
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const path: Node[] = [];
  for (let n = currentId ? byId.get(currentId) : undefined; n; ) {
    path.unshift(n);
    n = n.parentId ? byId.get(n.parentId) : undefined;
  }
  const current = path.at(-1);
  const taken = new Set(
    nodes.filter((n) => n.parentId === currentId).map((n) => n.choice?.toLowerCase())
  );
  const openings = nodes.filter((n) => !n.parentId);
  const error = (next.error ?? loadError) as Error | null;

  const status = (
    <div aria-live="polite">
      {next.isPending && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Writing the scene and checking it against the
          story. This can take a minute…
        </p>
      )}
      {error && (
        <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {error.message}
        </p>
      )}
    </div>
  );

  if (!current) {
    return (
      <div className="mx-auto max-w-xl space-y-6">
        <div className="space-y-3 rounded-lg border border-violet-500/30 bg-violet-500/5 p-4">
          <p className="text-sm text-muted-foreground">
            Pick a moment and take the story somewhere new. Your choices never change the real
            story, and only you can see them.
          </p>
          <StoryPointSelect
            label="Start from"
            points={storyPoints}
            value={startPoint}
            onChange={setStartPoint}
            disabled={next.isPending}
          />
          <Button
            className="gap-2 bg-violet-600 text-white hover:bg-violet-500"
            disabled={next.isPending || isLoading}
            onClick={() => next.mutate(null)}
          >
            <GitBranch className="h-4 w-4" /> Start here
          </Button>
          {status}
        </div>
        {openings.length > 0 && (
          <div>
            <h2 className="mb-2 text-sm font-semibold">Your stories</h2>
            <ul className="space-y-2">
              {openings.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    disabled={next.isPending}
                    onClick={() => open(n.id)}
                    className="w-full rounded-md border border-border px-3 py-2 text-left text-sm hover:border-violet-500/60"
                  >
                    {n.title}
                    <span className="block text-xs text-muted-foreground">
                      {n.startPoint.id !== 'start' ? 'After ' : ''}
                      {n.startPoint.title}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  return (
    <article className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5"
          disabled={next.isPending}
          onClick={() => open(current.parentId)}
        >
          <ArrowLeft className="h-4 w-4" /> {current.parentId ? 'Undo last choice' : 'All stories'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          onClick={async () => {
            // One paragraph per scene: the format Script to Episode reads.
            await navigator.clipboard.writeText(
              path.map((n) => n.scene.replace(/\s+/g, ' ')).join('\n\n')
            );
            setCopied(true);
          }}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy as script'}
        </Button>
      </div>

      {path.map((n) => (
        <section key={n.id} className="space-y-2">
          {n.choice && (
            <p className="border-l-2 border-violet-500 pl-3 text-sm italic text-violet-600 dark:text-violet-300">
              {n.choice}
            </p>
          )}
          <h2 className="text-lg font-semibold">{n.title}</h2>
          <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">{n.scene}</p>
          <p className="text-xs text-muted-foreground">{CHECKS[n.check]}</p>
        </section>
      ))}

      {current.choices.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          The end. Undo a choice to see where else it could go.
        </p>
      ) : (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">What happens next?</h3>
          {current.choices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={next.isPending}
              onClick={() => next.mutate(choice)}
              className="flex w-full items-center justify-between gap-3 rounded-md border border-violet-500/40 px-4 py-3 text-left text-sm hover:bg-violet-500/10 disabled:opacity-50"
            >
              {choice}
              {taken.has(choice.toLowerCase()) && (
                <span className="shrink-0 text-xs text-muted-foreground">Seen</span>
              )}
            </button>
          ))}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (idea.trim() && !next.isPending) next.mutate(idea.trim());
            }}
          >
            <input
              aria-label="Your own idea"
              placeholder="Or your own idea"
              value={idea}
              maxLength={200}
              onChange={(e) => setIdea(e.target.value)}
              className="h-10 min-w-0 flex-1 rounded-md border border-border bg-muted px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500/60"
            />
            <Button type="submit" variant="outline" disabled={!idea.trim() || next.isPending}>
              Go
            </Button>
          </form>
        </div>
      )}
      {status}
    </article>
  );
}
