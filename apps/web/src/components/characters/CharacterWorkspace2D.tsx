/**
 * 2D Character Studio workspace (/studio/characters/2d): make or upload a
 * character's art, then sheets and outfits drawn from it (server:
 * characterArt.generate). Results are image attachments on the wiki entity;
 * the cover picture is `entity.imageUrl`, which the 3D studio builds from.
 */
import { useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Box, ImageIcon, Loader2, Star, Trash2, Upload, Wand2 } from 'lucide-react';
import { trpcClient } from '@/utils/trpc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { SmartImage } from '@/components/SmartImage';
import { cn } from '@/lib/utils';
import { uploadFile } from '@/lib/upload-file';
import {
  useDetachMedia,
  useMediaAttachments,
  type MediaAttachment,
} from '@/hooks/useMediaAttachments';
import { WorkspaceHeader } from '@/components/characters/WorkspaceHeader';
import type { CharacterWorkspaceProps } from '@/components/characters/studio';
import { ART_KINDS, ART_STYLES, groupArt, type ArtKind, type ArtStyle } from './art';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export function CharacterWorkspace2D({ entity, canManage }: CharacterWorkspaceProps) {
  const qc = useQueryClient();
  const media = useMediaAttachments('entity', entity.id);
  const attachments = (media.data ?? []) as unknown as MediaAttachment[];
  const groups = groupArt(attachments);
  const cover = entity.imageUrl ?? null;

  const [kindChoice, setKind] = useState<ArtKind>('full_body');
  const [style, setStyle] = useState<ArtStyle>('match');
  const [notes, setNotes] = useState('');
  const [count, setCount] = useState(1);
  const [fromScratch, setFromScratch] = useState(false);
  /** Picture open in the large preview; null follows the cover. */
  const [openUrl, setOpenUrl] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const kind = ART_KINDS.find((k) => k.id === kindChoice)!;
  const preview = openUrl ?? cover;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['mediaAttachments', 'entity', entity.id] });
    void qc.invalidateQueries({ queryKey: ['entity', entity.id] });
    void qc.invalidateQueries({ queryKey: ['tripo', 'worldOverview'] });
  };
  const onError = (err: unknown) => {
    // Missing key / not enough credits open a global modal (query-client.ts).
    const e = err as {
      data?: { byokRequired?: boolean; insufficientCredits?: boolean };
      message?: string;
    };
    if (!e?.data?.byokRequired && !e?.data?.insufficientCredits) {
      toast.error(e?.message ?? 'Something went wrong');
    }
  };

  const generate = useMutation({
    mutationFn: () =>
      trpcClient.characterArt.generate.mutate({
        entityId: entity.id,
        kind: kind.id,
        style,
        notes: notes.trim() || undefined,
        fromScratch: !kind.needsCover && fromScratch,
        numImages: count,
      }),
    onSuccess: (r) => {
      setOpenUrl(r.images[0]?.url ?? null);
      toast.success(`${kind.label} ready`, {
        description: r.becameCover ? 'Set as the cover art.' : 'Saved to the gallery below.',
      });
      void qc.invalidateQueries({ queryKey: ['credit-balance'] });
      refresh();
    },
    onError,
  });

  const setCover = useMutation({
    mutationFn: (url: string) =>
      trpcClient.entities.update.mutate({ entityId: entity.id, imageUrl: url }),
    onSuccess: () => {
      toast.success('Cover art updated');
      setOpenUrl(null);
      refresh();
    },
    onError,
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (!file.type.startsWith('image/')) throw new Error('Pick an image file');
      if (file.size > MAX_UPLOAD_BYTES) throw new Error('Images can be up to 25 MB');
      const manifest = await uploadFile(file);
      const url = manifest.uploads[0]?.url;
      if (!url) throw new Error('Upload failed. Try again.');
      await trpcClient.media.attach.mutate({
        contentHash: manifest.contentHash,
        originalFilename: file.name,
        mimeType: manifest.mimeType,
        size: manifest.size,
        url,
        targetType: 'entity',
        targetId: entity.id,
        targetName: entity.name,
        category: 'image',
        subCategory: 'concept_art',
        label: file.name,
      });
      if (!cover) await trpcClient.entities.update.mutate({ entityId: entity.id, imageUrl: url });
      return url;
    },
    onSuccess: (url) => {
      setOpenUrl(url);
      toast.success(cover ? 'Picture added' : 'Picture added and set as the cover art');
    },
    onError,
    // The file may be attached even if setting the cover failed.
    onSettled: refresh,
  });

  const detach = useDetachMedia();
  const remove = (a: MediaAttachment) => {
    if (!window.confirm(`Remove "${a.label || 'this picture'}" from ${entity.name}?`)) return;
    detach.mutate(
      { id: a.id, targetType: 'entity', targetId: entity.id },
      {
        onSuccess: () => {
          if (openUrl === a.url) setOpenUrl(null);
          toast.success('Picture removed');
        },
        onError,
      }
    );
  };

  return (
    <div className="space-y-6">
      <WorkspaceHeader entity={entity} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="overflow-hidden">
          <CardContent className="space-y-3 p-4">
            <div className="relative flex aspect-square max-h-[560px] w-full items-center justify-center overflow-hidden rounded-md bg-muted/30">
              {preview ? (
                <SmartImage
                  key={preview}
                  src={preview}
                  alt={entity.name}
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="flex flex-col items-center gap-3 px-6 text-center">
                  <ImageIcon className="h-10 w-10 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    No art yet.{canManage && ' Generate a picture or upload your own to start.'}
                  </p>
                </div>
              )}
              {generate.isPending && (
                <div
                  role="status"
                  className="absolute inset-0 flex items-center justify-center gap-2 bg-background/70 text-sm"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Drawing {kind.label.toLowerCase()}…
                </div>
              )}
            </div>
            {preview && (
              <div className="flex flex-wrap items-center gap-2">
                {preview === cover ? (
                  <Badge variant="secondary">Cover art</Badge>
                ) : (
                  canManage && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={setCover.isPending}
                      onClick={() => setCover.mutate(preview)}
                    >
                      <Star className="mr-1 h-3.5 w-3.5" />
                      Set as cover
                    </Button>
                  )
                )}
                {cover && (
                  <Button asChild size="sm" variant="outline" className="ml-auto">
                    <Link
                      to="/studio/characters/3d"
                      search={{ universe: entity.universeAddress ?? undefined, entity: entity.id }}
                    >
                      <Box className="mr-1 h-3.5 w-3.5" />
                      Build cover in 3D
                    </Link>
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {canManage ? (
          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">What to make</legend>
              <div className="grid grid-cols-2 gap-2">
                {ART_KINDS.map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    aria-pressed={k.id === kind.id}
                    disabled={k.needsCover && !cover}
                    onClick={() => setKind(k.id)}
                    className={cn(
                      'rounded-lg border p-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                      k.id === kind.id ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                    )}
                  >
                    <span className="block text-sm font-medium">{k.label}</span>
                    <span className="block text-xs text-muted-foreground">{k.hint}</span>
                  </button>
                ))}
              </div>
              {!cover && (
                <p className="text-xs text-muted-foreground">
                  Make a portrait or full body first. The others are drawn from the cover art.
                </p>
              )}
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor="art-notes">Direction (optional)</Label>
              <Textarea
                id="art-notes"
                value={notes}
                maxLength={600}
                rows={3}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={kind.placeholder}
              />
            </div>

            <div className="flex gap-2">
              <Select value={style} onValueChange={(v) => setStyle(v as ArtStyle)}>
                <SelectTrigger aria-label="Art style">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ART_STYLES.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={String(count)} onValueChange={(v) => setCount(Number(v))}>
                <SelectTrigger className="w-[130px]" aria-label="Number of pictures">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[1, 2, 3, 4].map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n} picture{n === 1 ? '' : 's'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {cover && !kind.needsCover && (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="art-from-scratch"
                  checked={fromScratch}
                  onCheckedChange={(v) => setFromScratch(v === true)}
                />
                <Label htmlFor="art-from-scratch" className="text-sm font-normal">
                  New design (ignore the current cover)
                </Label>
              </div>
            )}

            <div className="flex gap-2">
              <Button
                className="flex-1"
                disabled={generate.isPending || (kind.needsCover && !cover)}
                onClick={() => generate.mutate()}
              >
                {generate.isPending ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Wand2 className="mr-1 h-4 w-4" />
                )}
                Generate {kind.label.toLowerCase()}
              </Button>
              <Button
                variant="outline"
                disabled={upload.isPending}
                onClick={() => fileInput.current?.click()}
              >
                {upload.isPending ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="mr-1 h-4 w-4" />
                )}
                Upload
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                aria-label="Upload character art"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = ''; // let the same file be picked again
                  if (file) upload.mutate(file);
                }}
              />
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Only this character&apos;s creator or a universe manager can make its art.
          </p>
        )}
      </div>

      {media.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : media.error ? (
        <p className="text-sm text-destructive">Could not load this character&apos;s pictures.</p>
      ) : (
        groups.map((g) => (
          <section key={g.id} className="space-y-2">
            <h3 className="text-sm font-medium">{g.label}</h3>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {g.items.map((a) => (
                <li key={a.id} className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenUrl(a.url)}
                    aria-label={`Open ${a.label || g.label}`}
                    className={cn(
                      'block w-full overflow-hidden rounded-lg border bg-muted/30',
                      preview === a.url && 'border-primary'
                    )}
                  >
                    <SmartImage
                      src={a.url}
                      alt={a.label || g.label}
                      className="aspect-square w-full object-contain"
                    />
                  </button>
                  {canManage && (
                    <Button
                      size="icon"
                      variant="secondary"
                      className="absolute right-1.5 top-1.5 h-7 w-7"
                      aria-label={`Remove ${a.label || g.label}`}
                      disabled={detach.isPending}
                      onClick={() => remove(a)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
