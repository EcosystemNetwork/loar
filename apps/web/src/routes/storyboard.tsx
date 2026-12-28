/**
 * /storyboard: describe a scene and get it staged in 3D, one rendered panel per
 * shot. Each panel can go straight to the Create console as a video start
 * frame, and the whole scene downloads as a Blender file. `?id=` opens a board.
 */
import { useState } from 'react';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, Clapperboard, Download, Film, Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import { trpcClient } from '@/utils/trpc';
import { awaitSessionValidation, useWalletAuth } from '@/lib/wallet-auth';
import { pageHead } from '@/lib/page-head';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export const Route = createFileRoute('/storyboard')({
  validateSearch: z.object({
    id: z.string().uuid().optional().catch(undefined),
    universe: z.string().optional(),
  }),
  head: () =>
    pageHead(
      '3D Storyboard',
      'Describe a scene and see it staged in 3D, shot by shot, before you generate it.'
    ),
  beforeLoad: async ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/storyboard' } });
    }
    await awaitSessionValidation();
  },
  component: StoryboardPage,
});

type Board = Awaited<ReturnType<typeof trpcClient.storyboard3d.get.query>>;
type CreateInput = Parameters<typeof trpcClient.storyboard3d.create.mutate>[0];

const ASPECTS = [
  { value: '16:9', label: 'Widescreen 16:9' },
  { value: '9:16', label: 'Vertical 9:16' },
  { value: '1:1', label: 'Square 1:1' },
  { value: '2.39:1', label: 'Cinema 2.39:1' },
];
const STYLES = [
  { value: 'color', label: 'Color' },
  { value: 'clay', label: 'Clay' },
  { value: 'noir', label: 'Black and white' },
];
type RenderWith = NonNullable<CreateInput['renderWith']>;
const RENDERERS: Array<{ value: RenderWith; label: string; note: string }> = [
  {
    value: 'auto',
    label: 'Automatic',
    note: 'Free. Your own GPU if it is connected, otherwise the LOAR cloud.',
  },
  {
    value: 'cloud',
    label: 'LOAR cloud',
    note: 'Free. Rendered in 3D on machines LOAR runs or rents.',
  },
  {
    value: 'shared',
    label: "A member's GPU",
    note: "Free. The GPU's owner can see the scene and its images, and could keep a copy. If none is available, or the scene uses a private universe, the LOAR cloud renders it.",
  },
  {
    value: 'google',
    label: 'Nano Banana Pro',
    note: 'Finished-looking frames drawn from your shots. Google bills your own key for each image.',
  },
  {
    value: 'openai',
    label: 'GPT Image 1.5',
    note: 'Finished-looking frames drawn from your shots. OpenAI bills your own key for each image.',
  },
];
const SHOTS = [3, 4, 6, 8, 10, 12].map((n) => ({ value: String(n), label: `${n} shots` }));
const NO_UNIVERSE = 'none';

const active = (b?: Board) => !!b && b.status !== 'completed' && b.status !== 'failed';
const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');
const framingLabel = (f: string) => {
  const s = f.replace(/_/g, ' ');
  return s === 'pov' ? 'POV' : s[0].toUpperCase() + s.slice(1);
};

function StoryboardPage() {
  const { id, universe } = Route.useSearch();
  const navigate = useNavigate({ from: '/storyboard' });
  const queryClient = useQueryClient();
  const { address } = useWalletAuth();
  const open = (next: string | undefined) => navigate({ search: (s) => ({ ...s, id: next }) });

  const status = useQuery({
    queryKey: ['storyboard3d', 'status'],
    queryFn: () => trpcClient.storyboard3d.status.query(),
  });
  const list = useQuery({
    queryKey: ['storyboard3d', 'list', address],
    queryFn: () => trpcClient.storyboard3d.list.query(),
  });
  const board = useQuery({
    queryKey: ['storyboard3d', 'board', id],
    queryFn: async () => {
      const b = await trpcClient.storyboard3d.get.query({ id: id! });
      if (!active(b)) void queryClient.invalidateQueries({ queryKey: ['storyboard3d', 'list'] });
      return b;
    },
    enabled: !!id,
    staleTime: 0,
    refetchInterval: (q) => (active(q.state.data) ? 3000 : false),
  });

  const started = (b: Board) => {
    queryClient.setQueryData(['storyboard3d', 'board', b.id], b);
    void queryClient.invalidateQueries({ queryKey: ['storyboard3d', 'list'] });
    void open(b.id);
  };
  // No automatic retry: each attempt writes a new plan and counts towards the hourly limit.
  const create = useMutation({
    mutationFn: (input: CreateInput) => trpcClient.storyboard3d.create.mutate(input),
    retry: false,
    onSuccess: started,
    onError: (e) => toast.error(message(e)),
  });
  const remove = useMutation({
    mutationFn: (boardId: string) => trpcClient.storyboard3d.remove.mutate({ id: boardId }),
    onSuccess: (_, boardId) => {
      if (boardId === id) void open(undefined);
      void queryClient.invalidateQueries({ queryKey: ['storyboard3d', 'list'] });
    },
    onError: (e) => toast.error(message(e)),
  });

  if (status.data && !status.data.enabled && !list.data?.length) {
    return (
      <EmptyState
        variant="page"
        icon={Clapperboard}
        title="3D storyboards are not switched on yet"
        description="Check back soon. You can still make stills and video from a prompt."
        actions={
          <Button asChild>
            <Link to="/create">Open Create</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="container mx-auto max-w-6xl space-y-10 px-4 py-8">
      <header className="space-y-2">
        <h1 className="font-display text-3xl font-semibold sm:text-4xl">3D Storyboard</h1>
        <p className="max-w-2xl text-muted-foreground">
          Describe a scene. LOAR builds the set, places your characters and cameras, and renders
          every shot, so you can fix the staging before you spend credits on video.
        </p>
      </header>

      <SceneForm
        busy={create.isPending}
        disabled={status.data?.enabled === false}
        sharedGpus={status.data?.sharedGpus === true}
        defaultUniverse={universe}
        onSubmit={(input) => create.mutate(input)}
      />

      {id &&
        (board.data ? (
          <BoardView key={board.data.id} board={board.data} onRevised={started} />
        ) : board.isError ? (
          <ErrorState
            title="Could not open that storyboard"
            error={board.error}
            onRetry={() => void board.refetch()}
          />
        ) : (
          <div className="flex justify-center py-16">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading" />
          </div>
        ))}

      {!!list.data?.length && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Your storyboards</h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {list.data.map((b) => (
              <li
                key={b.id}
                className={`relative overflow-hidden rounded-xl border bg-card/60 ${b.id === id ? 'border-primary' : ''}`}
              >
                <button
                  type="button"
                  className="block w-full text-left"
                  onClick={() => void open(b.id)}
                >
                  <div className="aspect-video bg-muted">
                    {b.panels[0] ? (
                      <img
                        src={b.panels[0].imageUrl}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                        {b.status === 'failed' ? 'Did not finish' : 'Rendering'}
                      </div>
                    )}
                  </div>
                  <div className="p-3 pr-12">
                    <p className="truncate font-medium">{b.title}</p>
                    <p className="text-sm text-muted-foreground">
                      {b.shotCount} shots, {new Date(b.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                </button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="absolute bottom-3 right-2"
                  aria-label={`Delete ${b.title}`}
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm(`Delete "${b.title}"? This cannot be undone.`)) {
                      remove.mutate(b.id);
                    }
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Picker({
  id,
  label,
  value,
  onChange,
  options,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function SceneForm({
  busy,
  disabled,
  sharedGpus,
  defaultUniverse,
  onSubmit,
}: {
  busy: boolean;
  disabled: boolean;
  sharedGpus: boolean;
  defaultUniverse?: string;
  onSubmit: (input: CreateInput) => void;
}) {
  const { address } = useWalletAuth();
  const [prompt, setPrompt] = useState('');
  const [shots, setShots] = useState('6');
  const [aspect, setAspect] = useState('16:9');
  const [style, setStyle] = useState('color');
  const [renderWith, setRenderWith] = useState<RenderWith>('auto');
  const renderers = RENDERERS.filter((r) => r.value !== 'shared' || sharedGpus);
  const [universe, setUniverse] = useState(defaultUniverse ?? NO_UNIVERSE);

  const universes = useQuery({
    queryKey: ['storyboard3d', 'universes', address],
    queryFn: async () => {
      const r = (await trpcClient.universes.getEditableByMe.query()) as {
        data?: Array<{ id: string; name?: string }>;
      };
      return r.data ?? [];
    },
  });
  const universeOptions = [
    { value: NO_UNIVERSE, label: 'None' },
    ...(universes.data ?? []).map((u) => ({ value: u.id, label: u.name || u.id })),
  ];
  // A linked universe the caller cannot edit is not in the list; fall back to none.
  const chosen = universeOptions.some((o) => o.value === universe) ? universe : NO_UNIVERSE;

  return (
    <form
      className="space-y-4 rounded-2xl border bg-card/60 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          prompt: prompt.trim(),
          shotCount: Number(shots),
          aspect: aspect as CreateInput['aspect'],
          style: style as CreateInput['style'],
          universeId: chosen === NO_UNIVERSE ? undefined : chosen,
          renderWith,
        });
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="scene">Scene</Label>
        <Textarea
          id="scene"
          rows={5}
          maxLength={4000}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Night, an empty street. Mara waits under a lamp. An old blue car pulls up and the driver says the bus isn't coming. She runs."
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Picker id="shots" label="Length" value={shots} onChange={setShots} options={SHOTS} />
        <Picker id="aspect" label="Frame" value={aspect} onChange={setAspect} options={ASPECTS} />
        <Picker id="style" label="Look" value={style} onChange={setStyle} options={STYLES} />
        <Picker
          id="universe"
          label="Use lore from"
          value={chosen}
          onChange={setUniverse}
          options={universeOptions}
        />
      </div>
      <div className="space-y-1.5">
        <div className="sm:max-w-sm">
          <Picker
            id="render-with"
            label="Render with"
            value={renderWith}
            onChange={(v) => setRenderWith(v as RenderWith)}
            options={renderers.map(({ value, label }) => ({ value, label }))}
          />
        </div>
        <p className="text-sm text-muted-foreground">
          {renderers.find((r) => r.value === renderWith)?.note}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy || disabled || prompt.trim().length < 10}>
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Clapperboard className="h-4 w-4" />
          )}
          {busy ? 'Planning the shots' : 'Make storyboard'}
        </Button>
        <p className="text-sm text-muted-foreground">
          {disabled
            ? 'New storyboards are paused right now.'
            : 'No LOAR credits. Your storyboards are not shown publicly.'}
        </p>
      </div>
    </form>
  );
}

function progressText(b: Board): string {
  if (b.status === 'queued') {
    return b.ahead > 0
      ? `Waiting for ${b.ahead} other ${b.ahead === 1 ? 'render' : 'renders'}`
      : 'Starting';
  }
  if (b.status === 'saving' || b.done >= b.shotCount) return 'Saving your panels';
  if (b.done) return `Rendered ${b.done} of ${b.shotCount} shots`;
  if (b.renderer === 'google' || b.renderer === 'openai') return 'Drawing the first shot';
  if (b.renderer === 'gpu') return 'Building the set on your GPU';
  return b.renderer === 'shared' ? "Building the set on a member's GPU" : 'Building the set';
}

function BoardView({ board, onRevised }: { board: Board; onRevised: (b: Board) => void }) {
  const [change, setChange] = useState('');
  const revise = useMutation({
    mutationFn: () =>
      trpcClient.storyboard3d.revise.mutate({ id: board.id, change: change.trim() }),
    retry: false,
    onSuccess: onRevised,
    onError: (e) => toast.error(message(e)),
  });

  if (board.status === 'failed') {
    return (
      <ErrorState
        title={`"${board.title}" did not finish`}
        description={board.error ?? 'The render failed. Try again.'}
      />
    );
  }

  return (
    <section className="space-y-5" aria-label={board.title}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-semibold">{board.title}</h2>
        {board.status === 'completed' && (
          <div className="flex flex-wrap gap-2">
            {board.sheetUrl && (
              <Button asChild variant="outline" size="sm">
                <a href={board.sheetUrl} target="_blank" rel="noreferrer">
                  <Download className="h-4 w-4" /> Contact sheet
                </a>
              </Button>
            )}
            {board.blendUrl && (
              <Button asChild variant="outline" size="sm">
                <a href={board.blendUrl} target="_blank" rel="noreferrer" download>
                  <Box className="h-4 w-4" /> Blender file
                </a>
              </Button>
            )}
          </div>
        )}
      </div>

      {active(board) ? (
        <div className="space-y-3 rounded-2xl border bg-card/60 p-6" role="status">
          <p className="flex items-center gap-2 font-medium">
            <Loader2 className="h-4 w-4 animate-spin" /> {progressText(board)}
          </p>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${Math.max(4, (board.done / board.shotCount) * 100)}%` }}
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {board.renderer === 'gpu'
              ? 'Rendering on your own GPU. If it goes offline, LOAR finishes the job.'
              : board.renderer === 'shared'
                ? "Rendering on another member's GPU. If it stops, LOAR finishes the job."
                : 'This takes a few minutes. You can leave this page and come back.'}
          </p>
        </div>
      ) : (
        <>
          <ol className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {board.panels.map((p, i) => (
              <li key={p.imageUrl} className="overflow-hidden rounded-xl border bg-card/60">
                <a href={p.imageUrl} target="_blank" rel="noreferrer">
                  <img
                    src={p.imageUrl}
                    alt={p.description || `Shot ${i + 1}`}
                    loading="lazy"
                    className="w-full bg-muted"
                  />
                </a>
                <div className="space-y-2 p-4">
                  <p className="flex justify-between gap-2 text-sm">
                    <span className="font-semibold">
                      {i + 1}. {framingLabel(p.framing)}
                    </span>
                    <span className="text-muted-foreground">{p.seconds}s</span>
                  </p>
                  {p.description && <p className="text-sm">{p.description}</p>}
                  {p.dialogue && <p className="text-sm italic text-primary">“{p.dialogue}”</p>}
                  <Button asChild size="sm" variant="outline">
                    <Link
                      to="/create"
                      search={{
                        mode: 'video',
                        image: p.imageUrl,
                        prompt: p.description || undefined,
                        universe: board.universeId ?? undefined,
                      }}
                    >
                      <Film className="h-4 w-4" /> Make this shot
                    </Link>
                  </Button>
                </div>
              </li>
            ))}
          </ol>
          <form
            className="flex flex-col gap-3 rounded-2xl border bg-card/60 p-4 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              revise.mutate();
            }}
          >
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="change">Change something</Label>
              <Textarea
                id="change"
                rows={2}
                maxLength={2000}
                value={change}
                onChange={(e) => setChange(e.target.value)}
                placeholder="Make shot 3 a low angle, and put the driver on the other side."
              />
            </div>
            <Button type="submit" disabled={revise.isPending || change.trim().length < 3}>
              {revise.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {revise.isPending ? 'Replanning' : 'Make a new version'}
            </Button>
          </form>
        </>
      )}
    </section>
  );
}
