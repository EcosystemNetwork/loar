/** Per-GPU sharing: on/off, hours, largest size and daily limit. */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';

type Gpu = Awaited<ReturnType<typeof trpcClient.gpu.list.query>>[number];
type Limits = Gpu['limits'];

const SHARED_WORKFLOW = 'wan22-5b-fast-t2v';
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const DAILY = [5, 10, 25, 50, 100];
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

const IDLE_TEXT: Record<NonNullable<Gpu['idle']>, string> = {
  busy: 'Waiting: this machine is busy with your own ComfyUI work.',
  failing: 'Paused: several shared clips in a row failed.',
  hours: 'Waiting: outside your sharing hours.',
  'daily-limit': "Waiting: today's limit is reached.",
};

const field = 'rounded-md border border-input bg-background px-2 py-1 text-sm';

export function ShareControls({ gpu, canShare }: { gpu: Gpu; canShare: boolean }) {
  const queryClient = useQueryClient();
  const callbacks = {
    onError: (err: Error) => toast.error(err.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['gpu', 'list'] }),
  };
  const setShared = useMutation({
    mutationFn: (shared: boolean) => trpcClient.gpu.setShared.mutate({ agentId: gpu.id, shared }),
    ...callbacks,
  });
  const setLimits = useMutation({
    mutationFn: (limits: Limits) => trpcClient.gpu.setLimits.mutate({ agentId: gpu.id, limits }),
    ...callbacks,
  });
  if (!gpu.shared && !canShare) return null;

  const { limits } = gpu;
  const save = (change: Partial<Limits>) =>
    setLimits.mutate({
      ...limits,
      ...change,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  const attempts = gpu.sharedDone + gpu.sharedFailed;

  return (
    <div className="mt-4 space-y-3 border-t border-border pt-4 text-sm">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={gpu.shared}
          disabled={setShared.isPending}
          onChange={(e) => setShared.mutate(e.target.checked)}
        />
        Render other people's clips and storyboards for pay
      </label>

      {gpu.shared && (
        <>
          {gpu.online && !gpu.workflows.includes(SHARED_WORKFLOW) && (
            <p className="text-violet-400">
              {gpu.workflows.includes('blender-storyboard')
                ? 'Getting storyboards only. To get clips too, this machine needs the fast model.'
                : 'Not getting shared clips yet: this machine is missing the fast model.'}{' '}
              Run <code>loar gpu check</code> to see which file to add.
            </p>
          )}
          {gpu.idle && (
            <p className={gpu.idle === 'failing' ? 'text-violet-400' : 'text-muted-foreground'}>
              {IDLE_TEXT[gpu.idle]}{' '}
              {gpu.idle === 'failing' && (
                <>
                  {gpu.lastFailure && <span className="break-words">{gpu.lastFailure} </span>}
                  <button
                    type="button"
                    className="underline"
                    disabled={setShared.isPending}
                    onClick={() => setShared.mutate(true)}
                  >
                    Try again
                  </button>
                </>
              )}
            </p>
          )}

          <fieldset className="flex flex-wrap gap-x-6 gap-y-3" disabled={setLimits.isPending}>
            <legend className="sr-only">Sharing limits for {gpu.name}</legend>
            <label className="flex items-center gap-2">
              When
              <select
                className={field}
                value={limits.hours ? 'hours' : 'always'}
                onChange={(e) =>
                  save({ hours: e.target.value === 'hours' ? { start: 22, end: 8 } : null })
                }
              >
                <option value="always">Any time</option>
                <option value="hours">Set hours</option>
              </select>
            </label>
            {limits.hours && (
              <span className="flex items-center gap-2">
                <HourSelect
                  label="Start sharing at"
                  value={limits.hours.start}
                  not={limits.hours.end}
                  onChange={(start) => save({ hours: { start, end: limits.hours!.end } })}
                />
                to
                <HourSelect
                  label="Stop sharing at"
                  value={limits.hours.end}
                  not={limits.hours.start}
                  onChange={(end) => save({ hours: { start: limits.hours!.start, end } })}
                />
              </span>
            )}
            <label className="flex items-center gap-2">
              Largest clip
              <select
                className={field}
                value={limits.maxSize}
                onChange={(e) => save({ maxSize: e.target.value as Limits['maxSize'] })}
              >
                <option value="480p">480p</option>
                <option value="720p">720p</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              Per day
              <select
                className={field}
                value={limits.dailyClips ?? ''}
                onChange={(e) =>
                  save({ dailyClips: e.target.value ? Number(e.target.value) : null })
                }
              >
                <option value="">No limit</option>
                {DAILY.map((n) => (
                  <option key={n} value={n}>
                    {n} clips
                  </option>
                ))}
              </select>
            </label>
          </fieldset>

          {attempts > 0 && (
            <p className="text-muted-foreground">
              {gpu.sharedDone} of {attempts} shared clips finished.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function HourSelect({
  label,
  value,
  not,
  onChange,
}: {
  label: string;
  value: number;
  /** The other end: a range can't start and stop in the same hour. */
  not: number;
  onChange: (hour: number) => void;
}) {
  return (
    <select
      aria-label={label}
      className={field}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {HOURS.map((h) => (
        <option key={h} value={h} disabled={h === not}>
          {hourLabel(h)}
        </option>
      ))}
    </select>
  );
}
