/**
 * Script-to-Episode
 *
 * Batch-generates video clips from a script with sequential frame
 * continuity, then auto-assembles them into an episode.
 *
 * Two phases:
 *  1. Input — script textarea, duration config, style/cast options
 *  2. Progress — per-scene status list, overall progress, completion link
 */

import { useState, useMemo, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  X,
  Loader2,
  Check,
  AlertCircle,
  Circle,
  ScrollText,
  Film,
  Sparkles,
  Clock,
  Link2,
  Split,
  RotateCw,
  SkipForward,
  StopCircle,
  PauseCircle,
} from 'lucide-react';
import { SpeakPromptButton } from '@/components/voice/SpeakPromptButton';
import { Link } from '@tanstack/react-router';
import { trpcClient } from '@/utils/trpc';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { ShowrunnerPanel } from './ShowrunnerPanel';
import { resolveIpfsUrlPreferred } from '@/utils/ipfs-url';

interface ScriptToEpisodeProps {
  universeId: string;
  onClose: () => void;
  onComplete?: (episodeId: string) => void;
}

type ClipDuration = 5 | 10 | 15 | 20;

const SHOT_CHECKS = [
  { id: 'off', label: 'Off', shotCheck: false, maxReshoots: 0 },
  { id: 'check', label: 'Check only', shotCheck: true, maxReshoots: 0 },
  { id: 'fix1', label: 'Reshoot once', shotCheck: true, maxReshoots: 1 },
  { id: 'fix2', label: 'Reshoot up to twice', shotCheck: true, maxReshoots: 2 },
] as const;

/** Server limit on scenes per episode. */
const MAX_SCENES = 200;

/** Server limit on `castMemberIds`. */
const MAX_CAST = 5;

export function ScriptToEpisode({ universeId, onClose, onComplete }: ScriptToEpisodeProps) {
  // ── Input state ──────────────────────────────────────────────────────

  const [title, setTitle] = useState('');
  const [script, setScript] = useState('');
  const [clipDuration, setClipDuration] = useState<ClipDuration>(10);
  const [targetDuration, setTargetDuration] = useState(60); // seconds
  const [stylePreset, setStylePreset] = useState('');
  const [qualityTarget, setQualityTarget] = useState<'draft' | 'standard' | 'premium'>('standard');
  const [mode, setMode] = useState<'continuity' | 'independent'>('continuity');
  const [maxRetries, setMaxRetries] = useState(10);
  const [audio, setAudio] = useState(true);
  const [castMemberIds, setCastMemberIds] = useState<string[]>([]);
  const { showrunnerEnabled } = useFeatureFlags();
  const [shotCheckId, setShotCheckId] = useState<(typeof SHOT_CHECKS)[number]['id']>('check');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // ── Job state ────────────────────────────────────────────────────────

  const [jobId, setJobId] = useState<string | null>(null);

  // ── Derived ──────────────────────────────────────────────────────────

  const parsedScenes = useMemo(() => {
    const paragraphs = script
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    return paragraphs;
  }, [script]);

  const isMultiScene = parsedScenes.length > 1;
  const sceneCount = isMultiScene
    ? parsedScenes.length
    : Math.max(1, Math.ceil(targetDuration / clipDuration));
  const estimatedDuration = sceneCount * clipDuration;

  const { data: castMembers } = useQuery({
    queryKey: ['cast', universeId],
    queryFn: () => trpcClient.cast.list.query({ universeId }),
  });

  const toggleCast = (id: string) =>
    setCastMemberIds((ids) => {
      if (ids.includes(id)) return ids.filter((x) => x !== id);
      return ids.length < MAX_CAST ? [...ids, id] : ids;
    });

  // ── Mutations ────────────────────────────────────────────────────────

  const shotCheck = SHOT_CHECKS.find((c) => c.id === shotCheckId)!;

  // Same inputs as `generateFromScript`, so the price shown is the price charged.
  const quoteInput = {
    universeId,
    sceneCount: Math.min(sceneCount, MAX_SCENES),
    clipDurationSec: clipDuration,
    mode,
    resolution: '720p',
    qualityTarget,
    audio,
    hasCast: castMemberIds.length > 0,
    maxReshoots: showrunnerEnabled ? shotCheck.maxReshoots : 0,
  };
  const { data: quote, isError: quoteFailed } = useQuery({
    queryKey: ['episodes.quoteScript', quoteInput],
    queryFn: () => trpcClient.episodes.quoteScript.query(quoteInput),
    enabled: !jobId,
    placeholderData: keepPreviousData,
    meta: { silent: true },
  });
  const tooExpensive = quote?.payment === 'credits' && quote.balance < quote.totalCredits;

  const generateMutation = useMutation({
    mutationFn: async () => {
      const result = await trpcClient.episodes.generateFromScript.mutate({
        universeId,
        title: title || 'Untitled Episode',
        script,
        clipDurationSec: clipDuration,
        ...(!isMultiScene ? { targetDurationSec: targetDuration } : {}),
        aspectRatio: '16:9',
        resolution: '720p',
        qualityTarget,
        mode,
        maxRetries,
        audio,
        ...(stylePreset ? { stylePreset } : {}),
        ...(showrunnerEnabled
          ? {
              showrunner: {
                shotCheck: shotCheck.shotCheck,
                maxReshoots: shotCheck.maxReshoots,
              },
            }
          : {}),
        ...(castMemberIds.length > 0 ? { castMemberIds } : {}),
      });
      return result;
    },
    onSuccess: (result) => {
      setJobId(result.jobId);
    },
  });

  const controlMutation = useMutation({
    mutationFn: async (action: 'abort' | 'skip' | 'retry') => {
      if (!jobId) return;
      await trpcClient.episodes.controlJob.mutate({ jobId, action });
    },
  });

  // ── Polling ──────────────────────────────────────────────────────────

  const { data: jobStatus } = useQuery({
    queryKey: ['scriptToEpisodeJob', jobId],
    queryFn: () => trpcClient.episodes.scriptJobStatus.query({ jobId: jobId! }),
    enabled: !!jobId,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === 'completed' || status === 'failed' || status === 'aborted') return false;
      return 5000;
    },
  });

  const completedCount = jobStatus?.clipResults.filter((r) => r.status === 'completed').length ?? 0;
  const failedCount = jobStatus?.clipResults.filter((r) => r.status === 'failed').length ?? 0;
  const totalClips = jobStatus?.clipCount ?? sceneCount;
  const progressPct =
    totalClips > 0 ? Math.round(((completedCount + failedCount) / totalClips) * 100) : 0;
  const isJobDone =
    jobStatus?.status === 'completed' ||
    jobStatus?.status === 'failed' ||
    jobStatus?.status === 'aborted';
  const isJobActive = !!jobStatus && !isJobDone;
  const awaitingIntervention = jobStatus?.status === 'awaiting_intervention';
  const currentClip = jobStatus?.clipResults?.[jobStatus.currentSceneIndex ?? 0] ?? null;

  // ── Format helpers ───────────────────────────────────────────────────

  function formatDuration(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  }

  // ── Render ───────────────────────────────────────────────────────────

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-card border border-border rounded-xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div className="flex items-center gap-2">
            <ScrollText className="h-5 w-5 text-emerald-400" />
            <h2 className="text-lg font-semibold text-foreground">Script to Episode</h2>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-zinc-400 hover:text-foreground"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {!jobId ? (
            /* ── Phase 1: Input ──────────────────────────────────────── */
            <>
              {showrunnerEnabled && (
                <ShowrunnerPanel
                  universeId={universeId}
                  clipDurationSec={clipDuration}
                  scenes={parsedScenes}
                  onScript={(nextScript, nextTitle) => {
                    setScript(nextScript);
                    if (nextTitle) setTitle(nextTitle);
                  }}
                />
              )}

              {/* Title */}
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">
                  Episode Title
                </label>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="My Episode"
                  className="bg-muted border-border text-foreground"
                />
              </div>

              {/* Script textarea */}
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">
                  Script
                  <span className="text-muted-foreground ml-1 font-normal">
                    (separate scenes with blank lines)
                  </span>
                </label>
                <textarea
                  value={script}
                  onChange={(e) => setScript(e.target.value)}
                  placeholder={`A wide cinematic shot of a futuristic city at dawn. Flying vehicles weave between towering skyscrapers as the sun rises over the horizon.\n\nInside a dimly lit control room, a team of analysts monitors holographic displays. Alert lights begin flashing red as an anomaly is detected.\n\nA lone figure in a dark coat steps out onto a rain-soaked rooftop, gazing down at the city below. Lightning illuminates their face as they make a fateful decision.`}
                  rows={8}
                  className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500/50 resize-y min-h-[120px]"
                />
                <div className="flex items-center gap-3 mt-1.5 text-xs text-muted-foreground">
                  <SpeakPromptButton
                    idleLabel="Speak a scene"
                    onTranscript={(text) =>
                      setScript((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${text}` : text))
                    }
                  />
                  <span>
                    {isMultiScene
                      ? `${parsedScenes.length} scenes detected`
                      : 'Single prompt mode — clips repeat with frame continuity'}
                  </span>
                </div>
              </div>

              {/* Duration config */}
              <div className="grid grid-cols-2 gap-4">
                {/* Clip duration */}
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                    Clip Duration
                  </label>
                  <div className="flex gap-1.5">
                    {([5, 10, 15, 20] as ClipDuration[]).map((d) => (
                      <button
                        key={d}
                        onClick={() => setClipDuration(d)}
                        className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                          clipDuration === d
                            ? 'bg-emerald-600 text-white'
                            : 'bg-muted text-muted-foreground hover:bg-foreground/10 hover:text-foreground/80'
                        }`}
                      >
                        {d}s
                      </button>
                    ))}
                  </div>
                </div>

                {/* Target duration (single-prompt mode only) */}
                {!isMultiScene && (
                  <div>
                    <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                      Target Duration
                    </label>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min={clipDuration}
                        max={1800}
                        step={clipDuration}
                        value={targetDuration}
                        onChange={(e) => setTargetDuration(Number(e.target.value) || clipDuration)}
                        className="bg-muted border-border text-foreground w-24"
                      />
                      <span className="text-xs text-muted-foreground">
                        seconds ({formatDuration(targetDuration)})
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Generation mode */}
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                  Generation Mode
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setMode('continuity')}
                    className={`flex items-start gap-2 px-3 py-2.5 rounded-lg text-left transition-colors border ${
                      mode === 'continuity'
                        ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-100'
                        : 'bg-muted/50 border-border text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <Link2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-medium">Continuity</div>
                      <div className="text-[10px] text-muted-foreground leading-snug mt-0.5">
                        Each scene seeds the next from its last frame. Pauses on failure — never
                        advances with a stale frame.
                      </div>
                    </div>
                  </button>
                  <button
                    onClick={() => setMode('independent')}
                    className={`flex items-start gap-2 px-3 py-2.5 rounded-lg text-left transition-colors border ${
                      mode === 'independent'
                        ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-100'
                        : 'bg-muted/50 border-border text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <Split className="h-4 w-4 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-medium">Independent</div>
                      <div className="text-[10px] text-muted-foreground leading-snug mt-0.5">
                        Scenes generated standalone. Failed scenes are skipped. Faster, no visual
                        chain.
                      </div>
                    </div>
                  </button>
                </div>

                {mode === 'continuity' && (
                  <div className="mt-2 flex items-center gap-2">
                    <label className="text-[11px] text-muted-foreground">
                      Auto-retries per scene:
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={50}
                      value={maxRetries}
                      onChange={(e) =>
                        setMaxRetries(Math.max(1, Math.min(50, Number(e.target.value) || 10)))
                      }
                      className="bg-muted border-border text-foreground w-16 h-7 text-xs"
                    />
                    <span className="text-[11px] text-muted-foreground/70">
                      then pause for your decision
                    </span>
                  </div>
                )}
              </div>

              {/* Quality */}
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                  Quality
                </label>
                <div className="flex gap-1.5">
                  {(['draft', 'standard', 'premium'] as const).map((q) => (
                    <button
                      key={q}
                      onClick={() => setQualityTarget(q)}
                      className={`px-3 py-1.5 rounded text-xs font-medium capitalize transition-colors ${
                        qualityTarget === q
                          ? 'bg-emerald-600 text-white'
                          : 'bg-muted text-muted-foreground hover:bg-foreground/10 hover:text-foreground/80'
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>

              {/* Sound */}
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={audio}
                  onChange={(e) => setAudio(e.target.checked)}
                  className="mt-0.5 accent-emerald-600"
                />
                <span className="text-xs">
                  <span className="font-medium text-foreground">Generate sound</span>
                  <span className="block text-[10px] text-muted-foreground mt-0.5">
                    Dialogue, ambience and effects from the video model. Your provider may charge
                    more for it.
                  </span>
                </span>
              </label>

              {/* Shot check */}
              {showrunnerEnabled && (
                <fieldset>
                  <legend className="text-xs font-medium text-muted-foreground mb-1.5">
                    Check finished shots against canon
                  </legend>
                  <div className="flex flex-wrap gap-1.5">
                    {SHOT_CHECKS.map(({ id, label }) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={shotCheckId === id}
                        onClick={() => setShotCheckId(id)}
                        className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                          shotCheckId === id
                            ? 'bg-violet-600 text-white'
                            : 'bg-muted text-muted-foreground hover:bg-foreground/10 hover:text-foreground/80'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {shotCheck.maxReshoots > 0 && (
                    <p className="text-[11px] text-muted-foreground mt-1.5">
                      Each reshoot is another paid video. At most{' '}
                      {sceneCount * (1 + shotCheck.maxReshoots)} videos for this episode instead of{' '}
                      {sceneCount}, before any retries.
                    </p>
                  )}
                </fieldset>
              )}

              {/* Cast (optional) */}
              {castMembers && castMembers.length > 0 && (
                <div>
                  <div className="text-xs font-medium text-muted-foreground mb-1.5">
                    Cast{' '}
                    <span className="text-muted-foreground/70 font-normal">
                      (optional, up to {MAX_CAST})
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {castMembers.map((member) => {
                      const selected = castMemberIds.includes(member.id);
                      return (
                        <button
                          key={member.id}
                          type="button"
                          aria-pressed={selected}
                          disabled={!selected && castMemberIds.length >= MAX_CAST}
                          onClick={() => toggleCast(member.id)}
                          className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-xs font-medium transition-colors disabled:opacity-50 ${
                            selected
                              ? 'bg-emerald-600 text-white'
                              : 'bg-muted text-muted-foreground hover:bg-foreground/10 hover:text-foreground/80'
                          }`}
                        >
                          {member.referenceImageUrls[0] && (
                            <img
                              src={resolveIpfsUrlPreferred(member.referenceImageUrls[0])}
                              alt=""
                              className="h-5 w-5 rounded object-cover"
                            />
                          )}
                          {member.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Style preset (optional) */}
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">
                  Style Preset{' '}
                  <span className="text-muted-foreground/70 font-normal">(optional)</span>
                </label>
                <Input
                  value={stylePreset}
                  onChange={(e) => setStylePreset(e.target.value)}
                  placeholder="e.g. cinematic, anime, photorealistic"
                  className="bg-muted border-border text-foreground"
                />
              </div>

              {/* Cost preview */}
              <div className="bg-muted/50 border border-border/50 rounded-lg p-3 flex items-center justify-between">
                <div className="flex items-center gap-4 text-sm">
                  <div className="flex items-center gap-1.5 text-foreground/80">
                    <Film className="h-4 w-4 text-emerald-400" />
                    <span className="font-medium">{sceneCount}</span>
                    <span className="text-muted-foreground">clips</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-foreground/80">
                    <Clock className="h-4 w-4 text-blue-400" />
                    <span className="font-medium">{formatDuration(estimatedDuration)}</span>
                    <span className="text-muted-foreground">total</span>
                  </div>
                </div>
                {quote && !quoteFailed && (
                  <div className="text-sm font-medium text-foreground/80" data-testid="quote">
                    {quote.payment === 'credits' &&
                      `${quote.totalCredits.toLocaleString()} credits`}
                    {quote.payment === 'own_key' && 'No LOAR credits'}
                    {quote.payment === 'unavailable' && 'Needs a provider key'}
                  </div>
                )}
              </div>
              {quoteFailed ? (
                <p className="text-xs text-muted-foreground">
                  The price could not be loaded. Nothing is charged until you generate.
                </p>
              ) : quote?.payment === 'credits' ? (
                <p className="text-xs text-muted-foreground">
                  You have {quote.balance.toLocaleString()} credits. Failed clips are not charged.
                  {quote.maxCredits > quote.totalCredits &&
                    ` Reshoots can bring it to ${quote.maxCredits.toLocaleString()} credits.`}
                  {tooExpensive && (
                    <>
                      {' '}
                      <Link to="/credits" className="text-primary underline">
                        Get more credits
                      </Link>{' '}
                      or shorten the episode.
                    </>
                  )}
                </p>
              ) : quote?.payment === 'own_key' ? (
                <p className="text-xs text-muted-foreground">
                  This runs on your own setup. Your provider may bill you, including for retries.
                </p>
              ) : quote?.payment === 'unavailable' ? (
                <p className="text-xs text-muted-foreground">
                  <Link to="/settings/api-keys" className="text-primary underline">
                    Add a provider key
                  </Link>{' '}
                  to generate this episode.
                </p>
              ) : null}
            </>
          ) : (
            /* ── Phase 2: Progress ─────────────────────────────────── */
            <>
              {/* Overall progress */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-foreground/80 font-medium">
                    {jobStatus?.status === 'completed'
                      ? 'Episode complete'
                      : jobStatus?.status === 'failed'
                        ? 'Generation failed'
                        : jobStatus?.status === 'aborted'
                          ? 'Aborted'
                          : jobStatus?.status === 'assembling'
                            ? 'Assembling episode...'
                            : awaitingIntervention
                              ? `Scene ${(jobStatus?.currentSceneIndex ?? 0) + 1} needs your decision`
                              : currentClip?.retryStatus === 'retrying' ||
                                  currentClip?.retryStatus === 'backing_off'
                                ? `Scene ${(jobStatus?.currentSceneIndex ?? 0) + 1} — retry ${currentClip.retryAttempt ?? 0}/${jobStatus?.maxRetries ?? 10}`
                                : `Generating scene ${(jobStatus?.currentSceneIndex ?? 0) + 1} of ${totalClips}...`}
                  </span>
                  <span className="text-muted-foreground">{progressPct}%</span>
                </div>
                <div className="w-full bg-muted rounded-full h-2">
                  <div
                    className={`h-2 rounded-full transition-all duration-500 ${
                      jobStatus?.status === 'failed' || jobStatus?.status === 'aborted'
                        ? 'bg-red-500'
                        : awaitingIntervention
                          ? 'bg-violet-500'
                          : 'bg-emerald-500'
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                {jobStatus?.mode ? (
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    {jobStatus.mode === 'continuity' ? (
                      <Link2 className="h-3 w-3" />
                    ) : (
                      <Split className="h-3 w-3" />
                    )}
                    <span>
                      {jobStatus.mode === 'continuity'
                        ? 'Continuity chain — next scene waits on this one'
                        : 'Independent mode — failures are skipped'}
                    </span>
                  </div>
                ) : null}
                {jobStatus?.creditsUsed ? (
                  <p className="text-xs text-violet-400">
                    {jobStatus.creditsUsed.toLocaleString()} credits used so far
                  </p>
                ) : null}
              </div>

              {/* Intervention banner — continuity mode hit max retries */}
              {awaitingIntervention && (
                <div className="bg-violet-900/20 border border-violet-700/40 rounded-lg p-4 space-y-3">
                  <div className="flex items-start gap-2">
                    <PauseCircle className="h-5 w-5 text-violet-400 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-violet-200">
                        Scene {(jobStatus?.currentSceneIndex ?? 0) + 1} paused — retries exhausted
                      </div>
                      <div className="text-xs text-violet-300/80 mt-1">
                        The next scene needs this one's last frame. Retry to try again, skip to
                        break the chain (next scene will start without a seed frame), or abort the
                        whole job.
                      </div>
                      {currentClip?.error ? (
                        <div
                          className="text-[11px] text-violet-300/70 mt-2 font-mono truncate"
                          title={currentClip.error}
                        >
                          Last error: {currentClip.error}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      className="bg-violet-600 hover:bg-violet-500 text-white gap-1.5 h-8"
                      disabled={controlMutation.isPending}
                      onClick={() => controlMutation.mutate('retry')}
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      Retry scene
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-violet-700/50 text-violet-200 hover:bg-violet-900/30 gap-1.5 h-8"
                      disabled={controlMutation.isPending}
                      onClick={() => controlMutation.mutate('skip')}
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                      Skip scene
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-red-800/50 text-red-300 hover:bg-red-950/40 gap-1.5 h-8"
                      disabled={controlMutation.isPending}
                      onClick={() => controlMutation.mutate('abort')}
                    >
                      <StopCircle className="h-3.5 w-3.5" />
                      Abort job
                    </Button>
                  </div>
                </div>
              )}

              {/* Scene list */}
              <div className="space-y-1 max-h-[400px] overflow-y-auto">
                {jobStatus?.clipResults.map((clip, i) => {
                  const isCurrent = (jobStatus?.currentSceneIndex ?? -1) === i;
                  const isBackingOff = clip.retryStatus === 'backing_off';
                  const isAwaiting = clip.retryStatus === 'awaiting_intervention';
                  const retryAtMs = clip.retryAt ? Date.parse(clip.retryAt) : 0;
                  const backoffRemaining =
                    isBackingOff && retryAtMs
                      ? Math.max(0, Math.ceil((retryAtMs - now) / 1000))
                      : 0;
                  return (
                    <div
                      key={i}
                      className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm ${
                        isAwaiting
                          ? 'bg-violet-900/15 border border-violet-700/30'
                          : isBackingOff
                            ? 'bg-violet-900/10 border border-violet-800/20'
                            : clip.status === 'generating'
                              ? 'bg-emerald-900/20 border border-emerald-800/30'
                              : clip.status === 'completed'
                                ? 'bg-muted/50'
                                : clip.status === 'failed'
                                  ? 'bg-red-900/10 border border-red-900/20'
                                  : 'bg-muted/30'
                      }`}
                    >
                      {/* Status icon */}
                      <div className="shrink-0">
                        {clip.status === 'pending' && (
                          <Circle className="h-4 w-4 text-muted-foreground/70" />
                        )}
                        {clip.status === 'generating' && !isBackingOff && (
                          <Loader2 className="h-4 w-4 text-emerald-400 animate-spin" />
                        )}
                        {isBackingOff && <Clock className="h-4 w-4 text-violet-400" />}
                        {isAwaiting && <PauseCircle className="h-4 w-4 text-violet-400" />}
                        {clip.status === 'completed' && (
                          <Check className="h-4 w-4 text-emerald-400" />
                        )}
                        {clip.status === 'failed' && !isAwaiting && (
                          <AlertCircle className="h-4 w-4 text-red-400" />
                        )}
                      </div>

                      {/* Scene info */}
                      <div className="flex-1 min-w-0">
                        <span className="text-muted-foreground mr-2 font-mono text-xs">
                          {String(i + 1).padStart(2, '0')}
                        </span>
                        <span
                          className={`${clip.status === 'completed' ? 'text-foreground/80' : 'text-muted-foreground'} truncate`}
                        >
                          {parsedScenes[i]?.slice(0, 60) || `Scene ${i + 1}`}
                          {(parsedScenes[i]?.length ?? 0) > 60 ? '...' : ''}
                        </span>
                        {isBackingOff ||
                        isAwaiting ||
                        (isCurrent && (clip.retryAttempt ?? 0) > 0) ? (
                          <div className="text-[10px] text-violet-400/80 mt-0.5">
                            {isAwaiting
                              ? `Paused — retries exhausted (${clip.retryAttempt}/${jobStatus?.maxRetries ?? 10})`
                              : isBackingOff
                                ? `Backing off ${backoffRemaining}s — retry ${clip.retryAttempt ?? 0}/${jobStatus?.maxRetries ?? 10}`
                                : `Retry ${clip.retryAttempt ?? 0}/${jobStatus?.maxRetries ?? 10}`}
                          </div>
                        ) : null}
                        {clip.shotCheck && clip.status !== 'failed' && (
                          <div className="text-[11px] text-muted-foreground mt-0.5">
                            {clip.shotCheck.status === 'checking' && 'Checking the shot…'}
                            {clip.shotCheck.status === 'reshooting' &&
                              `Reshooting: ${clip.shotCheck.problems.join('; ')}`}
                            {clip.shotCheck.status === 'passed' &&
                              (clip.shotCheck.reshoots > 0
                                ? 'Matches canon after a reshoot'
                                : 'Matches canon')}
                            {clip.shotCheck.status === 'problems' &&
                              `Possible problems: ${clip.shotCheck.problems.join('; ')}`}
                            {clip.shotCheck.status === 'unavailable' && 'Shot not checked'}
                          </div>
                        )}
                      </div>

                      {/* Inline retry-now button during backoff on the active scene */}
                      {isCurrent && isBackingOff && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 border-violet-700/40 text-violet-300 hover:bg-violet-900/30 gap-1"
                          disabled={controlMutation.isPending}
                          onClick={() => controlMutation.mutate('retry')}
                        >
                          <RotateCw className="h-3 w-3" />
                          Now
                        </Button>
                      )}

                      {/* Thumbnail for completed clips */}
                      {clip.status === 'completed' && clip.videoUrl && (
                        <video
                          src={resolveIpfsUrlPreferred(clip.videoUrl)}
                          className="h-10 w-16 rounded object-cover shrink-0"
                          muted
                          preload="metadata"
                        />
                      )}

                      {/* Error message */}
                      {clip.status === 'failed' && !isAwaiting && clip.error && (
                        <span
                          className="text-xs text-red-400 truncate max-w-[150px]"
                          title={clip.error}
                        >
                          {clip.error.slice(0, 40)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Completion error */}
              {jobStatus?.status === 'failed' && jobStatus.error && (
                <div className="bg-red-900/20 border border-red-800/30 rounded-lg p-3 text-sm text-red-300">
                  {jobStatus.error}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-border">
          <Button
            variant="ghost"
            size="sm"
            className="text-zinc-400 hover:text-foreground"
            onClick={onClose}
          >
            {isJobDone ? 'Close' : 'Cancel'}
          </Button>

          <div className="flex items-center gap-2">
            {!jobId && (
              <Button
                size="sm"
                className="bg-emerald-600 hover:bg-emerald-500 text-white gap-1.5"
                disabled={!script.trim() || generateMutation.isPending || tooExpensive}
                onClick={() => generateMutation.mutate()}
              >
                {generateMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                Generate Episode ({sceneCount} clips)
              </Button>
            )}

            {isJobActive && !awaitingIntervention && (
              <Button
                size="sm"
                variant="outline"
                className="border-red-800/50 text-red-300 hover:bg-red-950/40 gap-1.5"
                disabled={controlMutation.isPending}
                onClick={() => controlMutation.mutate('abort')}
              >
                <StopCircle className="h-4 w-4" />
                Abort job
              </Button>
            )}

            {jobStatus?.status === 'completed' && jobStatus.episodeId && (
              <Button
                size="sm"
                className="bg-emerald-600 hover:bg-emerald-500 text-white gap-1.5"
                onClick={() => {
                  onComplete?.(jobStatus.episodeId!);
                  onClose();
                }}
              >
                <Film className="h-4 w-4" />
                Open in Episode Builder
              </Button>
            )}
          </div>
        </div>

        {/* Error toast */}
        {generateMutation.isError && (
          <div className="absolute bottom-16 left-5 right-5 bg-red-900/90 border border-red-700 rounded-lg p-3 text-sm text-red-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{(generateMutation.error as Error).message}</span>
          </div>
        )}
      </div>
    </div>
  );
}
