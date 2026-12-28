/**
 * Scene Tools Panel
 *
 * Docks LOAR's finishing tools (slow-mo, restyle, extend, dub, lipsync,
 * relight, inpaint, outpaint, talking scene, captions) next to the timeline,
 * working on one scene. They otherwise live on separate pages whose output
 * had to be downloaded and re-uploaded to get back onto a node.
 *
 * Nothing is applied on its own: each finished clip or frame is listed at the
 * top, and the editor decides whether it replaces the scene's video or starts
 * the next scene. Results belong to the editor, not to this panel, so a job
 * that finishes after the panel is closed is still there on reopening.
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Film, Image as ImageIcon, Plus, Replace, Wand2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { VideoEditingToolbar } from '@/components/editing/VideoEditingToolbar';
import { DubLipsyncPanel } from '@/components/editing/DubLipsyncPanel';
import { TalkingScenePanel } from '@/components/editing/TalkingScenePanel';
import { FramePicker, InpaintStudio } from '@/components/editing/InpaintStudio';
import { OutpaintStudio } from '@/components/editing/OutpaintStudio';
import { RelightPanel } from '@/components/RelightPanel';
import { CaptionsPanel } from '@/components/voice-studio/CaptionsPanel';
import { SmartImage } from '@/components/SmartImage';
import type { useDubTracks } from '@/hooks/useDubTracks';
import { useVideoEditing } from '@/hooks/useVideoEditing';
import { resolveIpfsUrlPreferred } from '@/utils/ipfs-url';

export interface SceneToolResult {
  id: string;
  eventId: string;
  kind: 'video' | 'image';
  url: string;
  /** Tool that made it, e.g. "Restyle". */
  label: string;
}

export interface SceneToolsPanelProps {
  universeId: string;
  /** Mount with `key={eventId}`: running jobs report to the scene they started on. */
  eventId: string;
  title: string;
  videoUrl: string | null;
  /** The still this scene was animated from, when there is one. */
  sceneImageUrl: string | null;
  results: SceneToolResult[];
  generationEnabled: boolean;
  /** Held by the editor, so dubs finish with this panel closed. */
  dub?: ReturnType<typeof useDubTracks>;
  onResult: (result: Omit<SceneToolResult, 'id'>) => void;
  onReplaceVideo: (result: SceneToolResult) => void;
  onAddAsNextScene: (result: SceneToolResult) => void;
  onDismissResult: (id: string) => void;
  onClose: () => void;
}

const STILL_TOOLS = [
  ['enhance', 'Upscale / cut out'],
  ['relight', 'Relight'],
  ['inpaint', 'Inpaint'],
  ['outpaint', 'Outpaint'],
  ['talk', 'Make it talk'],
] as const;
type StillTool = (typeof STILL_TOOLS)[number][0];

/** The edit endpoints only accept http(s), so ipfs:// goes via the gateway. */
function toHttpUrl(url: string | null): string | null {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : resolveIpfsUrlPreferred(url) || null;
}

export function SceneToolsPanel({
  universeId,
  eventId,
  title,
  videoUrl,
  sceneImageUrl,
  results,
  generationEnabled,
  dub,
  onResult,
  onReplaceVideo,
  onAddAsNextScene,
  onDismissResult,
  onClose,
}: SceneToolsPanelProps) {
  const editing = useVideoEditing();
  const video = toHttpUrl(videoUrl);

  const [still, setStill] = useState<string | null>(() => toHttpUrl(sceneImageUrl));
  const [pickingFrame, setPickingFrame] = useState(false);
  const [stillTool, setStillTool] = useState<StillTool>('enhance');
  const [durationSec, setDurationSec] = useState<number | null>(null);

  const report = (kind: SceneToolResult['kind'], label: string) => (url: string) =>
    onResult({ eventId, kind, url, label });

  // The toolbar only logs failures; surface them, since these calls cost credits.
  const run =
    <P, R extends { videoUrl?: string; imageUrl?: string }>(
      label: string,
      op: (params: P) => Promise<R>
    ) =>
    async (params: P) => {
      try {
        const res = await op(params);
        if (res.videoUrl) report('video', label)(res.videoUrl);
        else if (res.imageUrl) report('image', label)(res.imageUrl);
        else toast.error(`${label} returned no media`);
        return res;
      } catch (err) {
        toast.error(`${label} failed`, {
          description: err instanceof Error ? err.message : 'Unknown error',
        });
        throw err;
      }
    };

  const toolbarProps = {
    onUpscale: run('Upscale', editing.upscale),
    onInterpolate: run('Slow-mo', editing.interpolate),
    onRestyle: run('Restyle', editing.restyle),
    onInpaint: run('Inpaint', editing.inpaint),
    onRemoveBackground: run('Remove background', editing.removeBackground),
    onExtend: run('Extend', editing.extend),
    isProcessing: editing.isProcessing,
    activeOperation: editing.activeOperation,
    lastResult: null,
    models: editing.models,
    getModelsForOperation: editing.getModelsForOperation,
  };

  return (
    <aside
      aria-label="AI tools"
      className="w-[440px] border-l border-border bg-background overflow-hidden flex flex-col shrink-0"
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
        <Wand2 className="h-4 w-4 text-violet-400 shrink-0" />
        <span className="text-sm font-medium shrink-0">AI tools</span>
        <span className="text-xs text-muted-foreground truncate flex-1">{title}</span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0"
          onClick={onClose}
          aria-label="Close AI tools"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {results.length > 0 && (
          <section aria-label="Results" className="space-y-2">
            {results.map((r) => (
              <div
                key={r.id}
                className="rounded-lg border border-violet-500/30 bg-violet-500/5 p-2"
              >
                <div className="flex items-center gap-1.5 text-xs mb-2">
                  {r.kind === 'video' ? (
                    <Film className="h-3.5 w-3.5 text-violet-400" />
                  ) : (
                    <ImageIcon className="h-3.5 w-3.5 text-violet-400" />
                  )}
                  <span className="font-medium flex-1">{r.label} result</span>
                  <button
                    type="button"
                    onClick={() => onDismissResult(r.id)}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={`Dismiss ${r.label} result`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {r.kind === 'video' ? (
                  <video
                    src={resolveIpfsUrlPreferred(r.url)}
                    controls
                    className="w-full rounded max-h-48 bg-black"
                  />
                ) : (
                  <SmartImage
                    src={r.url}
                    alt={`${r.label} result`}
                    className="w-full rounded max-h-48 object-contain"
                  />
                )}
                <div className="flex gap-2 mt-2">
                  {r.kind === 'video' ? (
                    <Button
                      size="sm"
                      variant={r.label === 'Extend' ? 'outline' : 'default'}
                      className="flex-1 h-8 text-xs"
                      onClick={() => onReplaceVideo(r)}
                    >
                      <Replace className="h-3.5 w-3.5 mr-1.5" />
                      Replace scene video
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1 h-8 text-xs"
                      onClick={() => {
                        setStill(toHttpUrl(r.url));
                        setPickingFrame(false);
                      }}
                    >
                      Keep editing this
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={r.kind === 'image' || r.label === 'Extend' ? 'default' : 'outline'}
                    className="flex-1 h-8 text-xs"
                    onClick={() => onAddAsNextScene(r)}
                  >
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    {r.kind === 'video' ? 'Add as next scene' : 'Animate as next scene'}
                  </Button>
                </div>
              </div>
            ))}
          </section>
        )}

        {!generationEnabled ? (
          <p className="flex items-center gap-2 rounded-lg border border-border p-3 text-xs text-muted-foreground">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            AI generation is temporarily disabled. Please check back soon.
          </p>
        ) : (
          <Tabs defaultValue={video ? 'video' : 'still'}>
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="video">Video</TabsTrigger>
              <TabsTrigger value="dub">Dub</TabsTrigger>
              <TabsTrigger value="still">Still</TabsTrigger>
              <TabsTrigger value="captions">Captions</TabsTrigger>
            </TabsList>

            <TabsContent value="video" className="space-y-3 mt-3">
              {video ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    Extend makes a new clip that carries on from the last frame.
                  </p>
                  <VideoEditingToolbar
                    {...toolbarProps}
                    videoUrl={video}
                    imageUrl={null}
                    hiddenTools={['upscale', 'remove_bg', 'inpaint']}
                  />
                </>
              ) : (
                <NoVideo />
              )}
            </TabsContent>

            {/* forceMount: keeps the picked languages when switching tabs. */}
            <TabsContent
              value="dub"
              forceMount
              className="space-y-3 mt-3 data-[state=inactive]:hidden"
            >
              {video ? (
                <>
                  <video
                    src={resolveIpfsUrlPreferred(video)}
                    preload="metadata"
                    className="hidden"
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (Number.isFinite(d)) setDurationSec(Math.max(1, d));
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    Dubbing takes a few minutes. You can close this panel; the result is added here
                    when it’s done.
                  </p>
                  <DubLipsyncPanel
                    videoUrl={video}
                    durationSec={durationSec ?? undefined}
                    onVideoReplaced={report('video', 'Dub')}
                    dub={dub}
                    sceneId={dub ? eventId : undefined}
                  />
                </>
              ) : (
                <NoVideo />
              )}
            </TabsContent>

            <TabsContent value="still" className="space-y-3 mt-3">
              {still && !pickingFrame ? (
                <>
                  <div className="flex items-center gap-3">
                    <SmartImage
                      src={still}
                      alt="Still being edited"
                      className="h-16 w-28 rounded object-cover border border-border"
                    />
                    {video && (
                      <Button size="sm" variant="outline" onClick={() => setPickingFrame(true)}>
                        Pick another frame
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {STILL_TOOLS.map(([id, label]) => (
                      <Button
                        key={id}
                        size="sm"
                        variant={stillTool === id ? 'default' : 'outline'}
                        aria-pressed={stillTool === id}
                        className="h-7 text-xs"
                        onClick={() => setStillTool(id)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  {stillTool === 'enhance' && (
                    <VideoEditingToolbar
                      {...toolbarProps}
                      videoUrl={null}
                      imageUrl={still}
                      hiddenTools={['interpolate', 'restyle', 'extend', 'inpaint']}
                    />
                  )}
                  {stillTool === 'relight' && (
                    <RelightPanel
                      imageUrl={still}
                      universeAddress={universeId}
                      onSuccess={(out) => out.images.forEach(report('image', 'Relight'))}
                    />
                  )}
                  {stillTool === 'inpaint' && (
                    <InpaintStudio
                      sourceImageUrl={still}
                      universeId={universeId}
                      onResult={report('image', 'Inpaint')}
                    />
                  )}
                  {stillTool === 'outpaint' && (
                    <OutpaintStudio
                      sourceImageUrl={still}
                      universeId={universeId}
                      onResult={report('image', 'Outpaint')}
                    />
                  )}
                  {stillTool === 'talk' && (
                    <TalkingScenePanel
                      imageUrl={still}
                      onComplete={report('video', 'Talking scene')}
                    />
                  )}
                </>
              ) : video ? (
                <FramePicker
                  videoUrl={resolveIpfsUrlPreferred(video)}
                  onCaptured={(url) => {
                    setStill(url);
                    setPickingFrame(false);
                  }}
                />
              ) : (
                <NoVideo />
              )}
            </TabsContent>

            <TabsContent value="captions" className="mt-3">
              <CaptionsPanel initialSourceUrl={video ?? undefined} />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </aside>
  );
}

function NoVideo() {
  return (
    <p className="rounded-lg border border-border p-3 text-xs text-muted-foreground">
      This scene has no video yet. Add one with Edit video, then come back.
    </p>
  );
}
