/**
 * Create a universe: name, cover image, description and visibility.
 * Includes AI cover image generation via the routed image catalog.
 */

import { createFileRoute, Link as RouterLink, useNavigate, redirect } from '@tanstack/react-router';
import { useState, useRef, useCallback } from 'react';
import { useWalletAuth, awaitSessionValidation } from '@/lib/wallet-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { trpc, trpcClient } from '@/utils/trpc';
import {
  CheckCircle2,
  Loader2,
  AlertCircle,
  Sparkles,
  Image as ImageIcon,
  ArrowLeft,
  Upload,
  Link,
  X,
  Crop,
  Lock,
  Globe,
} from 'lucide-react';
import { ImageCropper } from '@/components/ImageCropper';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { defaultUniverseCoverUrl } from '@/lib/default-cover';
import { ModelSelector } from '@/components/ModelSelector';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { pageHead } from '@/lib/page-head';
import { z } from 'zod';

export const Route = createFileRoute('/cinematicUniverseCreate')({
  head: () => pageHead('Create a universe', 'Name your story world and start building it.'),
  validateSearch: z.object({
    /** Prefills the description, e.g. from the homepage prompt bar. */
    description: z.string().max(1000).optional().catch(undefined),
  }),
  beforeLoad: async ({ context, location }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: location.href } });
    }
    await awaitSessionValidation();
  },
  component: CinematicUniverseCreate,
});

function CinematicUniverseCreate() {
  const { isAuthenticated, isAuthenticating } = useWalletAuth();
  const navigate = useNavigate();
  const { description: initialDescription } = Route.useSearch();
  const queryClient = useQueryClient();
  const { mintingEnabled } = useFeatureFlags();
  // Free accounts are capped (server: services/universe-quota.ts).
  const allowanceQuery = useQuery(
    trpc.universes.getCreationAllowance.queryOptions(undefined, { enabled: isAuthenticated })
  );
  const allowance = allowanceQuery.data;

  const [universeName, setUniverseName] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [description, setDescription] = useState(initialDescription ?? '');
  const [isLaunchPrivate, setLaunchPrivate] = useState(true);
  const [createdId, setCreatedId] = useState<string | null>(null);

  // Cover image state
  const [isGeneratingCover, setIsGeneratingCover] = useState(false);
  const [isUploadingCover, setIsUploadingCover] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [portraitPreview, setPortraitPreview] = useState<string | null>(null);
  const [portraitImageUrl, setPortraitImageUrl] = useState('');
  // '' = auto routing (server picks model via image.generate routing engine).
  // VITE_DEFAULT_IMAGE_MODEL still overrides if set, so ops can pin a model.
  const [coverModel, setCoverModel] = useState<string>(
    import.meta.env.VITE_DEFAULT_IMAGE_MODEL || ''
  );
  const [coverInputMode, setCoverInputMode] = useState<'upload' | 'url' | 'generate'>('upload');
  const coverFileRef = useRef<HTMLInputElement>(null);

  // Cropper state — shown after file is picked, before upload
  // cropPhase: 'landscape' = 16:9 crop first, 'portrait' = 3:4 crop second
  const [cropperSrc, setCropperSrc] = useState<string | null>(null);
  const [cropperFile, setCropperFile] = useState<File | null>(null);
  const [cropPhase, setCropPhase] = useState<'landscape' | 'portrait'>('landscape');
  // Keep original source so we can re-crop for portrait after landscape is done
  const [originalSrc, setOriginalSrc] = useState<string | null>(null);

  // Cover image generation — routes through image.generate so the same model
  // catalog, auto-routing, and credit accounting used everywhere else apply
  // here too. coverModel === '' falls back to auto routing.
  const generateCoverMutation = useMutation({
    mutationFn: async () => {
      const prompt = `Epic cinematic universe cover art for "${universeName}". ${description}. Professional movie poster style, high quality, dramatic lighting`;

      const result = await trpcClient.image.generate.mutate({
        prompt,
        task: 'text_to_image',
        imageSize: 'landscape_16_9',
        numImages: 1,
        routingMode: coverModel ? 'manual' : 'auto',
        ...(coverModel ? { selectedModelId: coverModel } : {}),
      });

      return result;
    },
    onSuccess: async (data) => {
      const tempUrl = data?.status === 'completed' ? data.imageUrls?.[0] : undefined;
      if (!tempUrl) {
        toast.error('Image was generated but no URL was returned. Please try again.');
        return;
      }

      setCoverPreview(tempUrl);

      // Copy the temporary URL into permanent storage
      try {
        const imgRes = await fetch(tempUrl);
        if (!imgRes.ok) throw new Error(`Failed to fetch generated image`);
        const blob = await imgRes.blob();
        const pinnedUrl = await uploadBlob(blob, 'ai-cover.jpg');
        if (pinnedUrl) {
          setImageUrl(pinnedUrl);
          setCoverPreview(pinnedUrl);
        } else {
          // Upload failed — fall back to temp URL (will expire in ~24h)
          setImageUrl(tempUrl);
          toast.warning('Could not pin image to permanent storage. Using temporary URL.');
        }
      } catch {
        // Pinata upload failed — use temp URL as fallback
        setImageUrl(tempUrl);
        toast.warning('Could not pin image to permanent storage. Using temporary URL.');
      }
    },
    onError: (error: any) => {
      const msg = error?.message || 'Unknown error';
      if (msg.includes('Insufficient credits') || msg.includes('PRECONDITION_FAILED')) {
        toast.error(
          'Not enough credits to generate a cover image. Purchase credits in the Credits page.'
        );
      } else {
        toast.error(`Failed to generate cover: ${msg}`);
      }
    },
  });

  const handleGenerateCover = async () => {
    if (!universeName) {
      toast.warning('Please enter a universe name first');
      return;
    }
    setIsGeneratingCover(true);
    try {
      await generateCoverMutation.mutateAsync();
    } finally {
      setIsGeneratingCover(false);
    }
  };

  // Step 1: user picks a file → validate and open landscape cropper first
  const handleCoverFilePick = useCallback((file: File) => {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];
    if (!allowedTypes.includes(file.type)) {
      toast.error('Please upload an image file (JPEG, PNG, GIF, WebP, or AVIF)');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Image must be under 10MB');
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setCropperFile(file);
    setCropperSrc(objectUrl);
    setOriginalSrc(objectUrl);
    setCropPhase('landscape');
  }, []);

  // Shared upload helper — uploads a blob and returns the URL
  const uploadBlob = useCallback(async (blob: Blob, filename: string): Promise<string | null> => {
    const file = new File([blob], filename, { type: 'image/jpeg' });

    setIsUploadingCover(true);
    setUploadProgress(0);

    try {
      const serverUrl = import.meta.env.VITE_SERVER_URL || 'http://localhost:3000';

      // Pre-flight: verify session cookie is valid before uploading
      const meRes = await fetch(`${serverUrl}/auth/me`, { credentials: 'include' });
      if (!meRes.ok || !(await meRes.json()).authenticated) {
        toast.error('Session expired. Please sign in again.');
        return null;
      }

      const formData = new FormData();
      formData.append('file', file);

      const result = await new Promise<{ manifest: { uploads: { url: string }[] } }>(
        (resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.upload.addEventListener('progress', (e) => {
            if (e.lengthComputable) setUploadProgress(Math.round((e.loaded / e.total) * 100));
          });
          xhr.addEventListener('load', () => {
            if (xhr.status >= 200 && xhr.status < 300) {
              try {
                resolve(JSON.parse(xhr.responseText));
              } catch {
                reject(new Error('Invalid response'));
              }
            } else {
              try {
                const err = JSON.parse(xhr.responseText);
                reject(new Error(err.message || `Upload failed (${xhr.status})`));
              } catch {
                reject(new Error(`Upload failed (${xhr.status})`));
              }
            }
          });
          xhr.addEventListener('error', () => reject(new Error('Network error')));
          xhr.addEventListener('timeout', () =>
            reject(new Error('Upload timed out — please try again'))
          );
          xhr.timeout = 30000; // 30s timeout
          xhr.open('POST', `${serverUrl}/api/upload`);
          xhr.withCredentials = true;
          xhr.send(formData);
        }
      );

      return result.manifest.uploads[0]?.url || null;
    } catch (err) {
      toast.error(`Upload failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
      return null;
    } finally {
      setIsUploadingCover(false);
      setUploadProgress(0);
    }
  }, []);

  // Step 2: user confirms landscape crop → upload, then open portrait cropper
  const handleLandscapeCrop = useCallback(
    async (blob: Blob) => {
      setCropperSrc(null);

      const uploadedUrl = await uploadBlob(blob, 'cover.jpg');
      if (!uploadedUrl) {
        // Upload failed — don't proceed to portrait phase
        setCropperFile(null);
        return;
      }

      setImageUrl(uploadedUrl);
      setCoverPreview(URL.createObjectURL(blob));

      // Now open the portrait cropper on the same original image
      if (originalSrc) {
        setCropPhase('portrait');
        setCropperSrc(originalSrc);
      }
    },
    [uploadBlob, originalSrc]
  );

  // Step 3: user confirms portrait crop → upload portrait version
  const handlePortraitCrop = useCallback(
    async (blob: Blob) => {
      setCropperSrc(null);
      setCropperFile(null);

      const uploadedUrl = await uploadBlob(blob, 'cover-portrait.jpg');
      if (uploadedUrl) {
        setPortraitImageUrl(uploadedUrl);
        setPortraitPreview(URL.createObjectURL(blob));
      }
    },
    [uploadBlob]
  );

  // Dispatch to the right handler based on crop phase
  const handleCoverCrop = useCallback(
    (blob: Blob) => {
      if (cropPhase === 'landscape') {
        handleLandscapeCrop(blob);
      } else {
        handlePortraitCrop(blob);
      }
    },
    [cropPhase, handleLandscapeCrop, handlePortraitCrop]
  );

  const handleCropCancel = useCallback(() => {
    if (cropPhase === 'portrait') {
      // Skip portrait crop — landscape was already uploaded, just close
      setCropperSrc(null);
      setCropperFile(null);
      return;
    }
    setCropperSrc(null);
    setCropperFile(null);
    if (originalSrc) {
      URL.revokeObjectURL(originalSrc);
      setOriginalSrc(null);
    }
  }, [cropPhase, originalSrc]);

  const handleClearCover = () => {
    setImageUrl('');
    setPortraitImageUrl('');
    setCoverPreview(null);
    setPortraitPreview(null);
    setCropperSrc(null);
    setCropPhase('landscape');
    if (originalSrc) {
      URL.revokeObjectURL(originalSrc);
      setOriginalSrc(null);
    }
    setCropperFile(null);
    if (coverFileRef.current) coverFileRef.current.value = '';
  };

  const createMutation = useMutation({
    mutationFn: () =>
      trpcClient.universes.createForFun.mutate({
        name: universeName.trim(),
        description: description.trim(),
        imageUrl: imageUrl.trim() || defaultUniverseCoverUrl(),
        portraitImageUrl: portraitImageUrl || undefined,
        isPrivate: isLaunchPrivate,
      }),
    onSuccess: (saved) => {
      setCreatedId(saved.data.id);
      void queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error('Could not create the universe', {
        description: err instanceof Error ? err.message : undefined,
      });
    },
  });
  const creating = createMutation.isPending;

  const handleCreateUniverse = async () => {
    if (!isAuthenticated) {
      toast.error('Please sign in to continue');
      navigate({
        to: '/login',
        search: { redirect: window.location.pathname + window.location.search },
      });
      return;
    }
    if (!universeName.trim() || !description.trim()) {
      toast.error('Please fill in a universe name and description');
      return;
    }
    createMutation.mutate();
  };

  // Wait for the session check so signed-in users never see a sign-in prompt.
  if (isAuthenticating) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  // Creation turned off by an admin (/admin/ops).
  if (!mintingEnabled) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <Card className="w-full max-w-md">
          <CardContent className="text-center space-y-4 p-8">
            <AlertCircle className="h-16 w-16 mx-auto mb-4 text-yellow-600" />
            <h2 className="text-2xl font-bold">Universe Creation Unavailable</h2>
            <p className="text-muted-foreground">
              Creating new universes is temporarily disabled. Check back soon.
            </p>
            <Button size="lg" variant="outline" onClick={() => (window.location.href = '/')}>
              <ArrowLeft className="h-5 w-5 mr-2" />
              Back Home
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Before the cap check, so the universe that used the last slot still shows.
  if (createdId) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <Card className="w-full max-w-2xl">
          <CardContent className="text-center space-y-6 p-10">
            <CheckCircle2 className="h-20 w-20 mx-auto text-green-500" />
            <h2 className="text-3xl font-bold">Universe created!</h2>
            <p className="text-muted-foreground text-lg">
              {universeName} is ready. Add people, places, factions and lore now. They go straight
              into its wiki.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <RouterLink to="/create" search={{ universe: createdId }}>
                <Button size="lg" className="w-full">
                  <Sparkles className="h-5 w-5 mr-2" />
                  Add people, places & lore
                </Button>
              </RouterLink>
              <RouterLink to="/universe/$id" params={{ id: createdId }}>
                <Button size="lg" variant="outline" className="w-full">
                  Open the editor
                </Button>
              </RouterLink>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Free universe cap reached.
  if (allowance?.remaining === 0) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <Card className="w-full max-w-md">
          <CardContent className="text-center space-y-4 p-8">
            <Sparkles className="h-16 w-16 mx-auto mb-4 text-primary" />
            <h2 className="text-2xl font-bold">You've used your free universes</h2>
            <p className="text-muted-foreground">
              Free accounts can create up to {allowance.limit} universes. Subscribe to any plan to
              create as many as you like. Every plan also includes monthly credits.
            </p>
            <RouterLink to="/pricing">
              <Button size="lg" className="w-full">
                See plans
              </Button>
            </RouterLink>
            <RouterLink to="/dashboard">
              <Button size="lg" variant="ghost" className="w-full">
                Back to dashboard
              </Button>
            </RouterLink>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen md:h-full bg-background md:overflow-hidden">
      <div className="h-full max-w-6xl mx-auto px-4 py-6 md:p-8 flex flex-col">
        <div className="mb-6">
          <h1 className="text-2xl md:text-4xl font-bold mb-2">Create Your Universe</h1>
          <p className="text-muted-foreground text-sm md:text-lg">
            Name your story world and start building it.
          </p>
        </div>

        <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6 min-h-0">
          {/* Form Panel */}
          <Card className="flex flex-col overflow-hidden">
            <CardContent className="p-6 flex-1 overflow-y-auto space-y-4">
              <div>
                <Label htmlFor="universeName" className="text-sm font-semibold mb-2 block">
                  Universe Name
                </Label>
                <Input
                  id="universeName"
                  placeholder="e.g., Marvel Cinematic Universe"
                  value={universeName}
                  onChange={(e) => setUniverseName(e.target.value)}
                  disabled={creating || isGeneratingCover}
                  className="h-11"
                />
              </div>

              <div>
                <Label className="text-sm font-semibold mb-2 block">Cover Image</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Optional. Leave this blank and we use a default cover — you can replace it later.
                  Upload, paste a URL, or generate one if you want your own.
                </p>

                {/* Cover previews — landscape + portrait side by side */}
                {coverPreview && !cropperSrc && (
                  <div className="mb-2 space-y-2">
                    <div className="flex gap-2">
                      {/* Landscape preview */}
                      <div className="relative flex-1 rounded-lg overflow-hidden border">
                        <img
                          src={coverPreview}
                          alt="Landscape cover"
                          className="w-full aspect-video object-cover"
                        />
                        <span className="absolute bottom-1 left-1 text-[10px] bg-black/60 text-white px-1.5 py-0.5 rounded">
                          16:9
                        </span>
                      </div>
                      {/* Portrait preview */}
                      <div className="relative w-20 rounded-lg overflow-hidden border">
                        {portraitPreview ? (
                          <img
                            src={portraitPreview}
                            alt="Portrait cover"
                            className="w-full aspect-[3/4] object-cover"
                          />
                        ) : (
                          <div className="w-full aspect-[3/4] bg-muted flex items-center justify-center">
                            <Crop className="h-3.5 w-3.5 text-muted-foreground" />
                          </div>
                        )}
                        <span className="absolute bottom-1 left-1 text-[10px] bg-black/60 text-white px-1.5 py-0.5 rounded">
                          3:4
                        </span>
                      </div>
                    </div>
                    {!creating && (
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            if (originalSrc) {
                              setCropPhase('landscape');
                              setCropperSrc(originalSrc);
                            } else {
                              setCropperSrc(coverPreview);
                              setCropPhase('landscape');
                            }
                          }}
                          className="flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-muted hover:bg-muted/80 text-muted-foreground transition-colors"
                          title="Re-crop images"
                        >
                          <Crop className="h-3 w-3" />
                          Re-crop
                        </button>
                        {!portraitPreview && originalSrc && (
                          <button
                            type="button"
                            onClick={() => {
                              setCropPhase('portrait');
                              setCropperSrc(originalSrc);
                            }}
                            className="flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-primary/10 hover:bg-primary/20 text-primary transition-colors"
                            title="Add portrait crop"
                          >
                            <Crop className="h-3 w-3" />
                            Add portrait crop
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleClearCover}
                          className="flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-muted hover:bg-muted/80 text-muted-foreground transition-colors ml-auto"
                          title="Remove"
                        >
                          <X className="h-3 w-3" />
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Mode tabs */}
                <div className="flex gap-1 mb-2">
                  {(
                    [
                      { key: 'upload', label: 'Upload', icon: Upload },
                      { key: 'url', label: 'URL', icon: Link },
                      { key: 'generate', label: 'AI Generate', icon: Sparkles },
                    ] as const
                  ).map(({ key, label, icon: Icon }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setCoverInputMode(key)}
                      disabled={creating}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                        coverInputMode === key
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground hover:bg-muted/80'
                      } disabled:opacity-50`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  ))}
                </div>

                {/* Upload mode */}
                {coverInputMode === 'upload' && (
                  <div>
                    <input
                      ref={coverFileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/gif,image/webp,image/avif"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleCoverFilePick(file);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />

                    {/* Cropper — shown after file pick, before upload */}
                    {cropperSrc ? (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className="text-xs">
                            {cropPhase === 'landscape'
                              ? 'Step 1/2 — Landscape (16:9)'
                              : 'Step 2/2 — Portrait (3:4)'}
                          </Badge>
                          <span className="text-xs text-muted-foreground">
                            {cropPhase === 'landscape'
                              ? 'For billboard & wide cards'
                              : 'For poster cards'}
                          </span>
                        </div>
                        <ImageCropper
                          key={cropPhase}
                          src={cropperSrc}
                          aspectRatio={cropPhase === 'landscape' ? 16 / 9 : 3 / 4}
                          outputWidth={cropPhase === 'landscape' ? 1280 : 600}
                          onCrop={handleCoverCrop}
                          onCancel={handleCropCancel}
                        />
                      </div>
                    ) : (
                      <div
                        onClick={() => !isUploadingCover && coverFileRef.current?.click()}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const file = e.dataTransfer.files[0];
                          if (file) handleCoverFilePick(file);
                        }}
                        className={`cursor-pointer rounded-lg border-2 border-dashed p-4 text-center transition-colors hover:border-primary/50 ${
                          isUploadingCover ? 'pointer-events-none opacity-70' : ''
                        }`}
                      >
                        {isUploadingCover ? (
                          <div className="space-y-2">
                            <Loader2 className="h-5 w-5 mx-auto animate-spin text-primary" />
                            <div className="w-full bg-muted rounded-full h-1.5">
                              <div
                                className="bg-primary h-1.5 rounded-full transition-all"
                                style={{ width: `${uploadProgress}%` }}
                              />
                            </div>
                            <p className="text-xs text-muted-foreground">
                              Uploading... {uploadProgress}%
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <Upload className="h-5 w-5 mx-auto text-muted-foreground" />
                            <p className="text-xs text-muted-foreground">
                              Drop an image or click to browse
                            </p>
                            <p className="text-[10px] text-muted-foreground/60">
                              JPEG, PNG, GIF, WebP, AVIF — max 10MB
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* URL mode */}
                {coverInputMode === 'url' && (
                  <Input
                    placeholder="https://example.com/cover.jpg"
                    value={imageUrl}
                    onChange={(e) => {
                      setImageUrl(e.target.value);
                      setCoverPreview(e.target.value || null);
                    }}
                    disabled={creating}
                    className="h-11"
                  />
                )}

                {/* AI Generate mode */}
                {coverInputMode === 'generate' && (
                  <div className="space-y-2">
                    <div className="flex items-end gap-2">
                      <div className="flex-1 min-w-0">
                        <ModelSelector
                          type="image"
                          task="text_to_image"
                          value={coverModel}
                          onChange={setCoverModel}
                          label="Model"
                          compact
                        />
                      </div>
                      <Button
                        type="button"
                        onClick={handleGenerateCover}
                        disabled={isGeneratingCover || creating || !universeName}
                        variant="outline"
                        className="h-11"
                      >
                        {isGeneratingCover ? (
                          <>
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                            Generating...
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-4 w-4 mr-2" />
                            Generate
                          </>
                        )}
                      </Button>
                    </div>
                    {!universeName && (
                      <p className="text-xs text-muted-foreground">
                        Enter a universe name above to generate a cover
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div>
                <Label htmlFor="description" className="text-sm font-semibold mb-2 block">
                  Description
                </Label>
                <Textarea
                  id="description"
                  placeholder="Describe your universe and its narrative..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={creating || isGeneratingCover}
                  className="min-h-[100px] resize-none"
                  maxLength={1000}
                />
                <p className="text-[10px] text-muted-foreground mt-1 text-right tabular-nums">
                  {description.length}/1000
                </p>
              </div>

              <div className="space-y-3">
                <Label className="text-sm font-semibold block">Who can see it</Label>
                <div className="grid grid-cols-2 gap-3">
                  {(
                    [
                      {
                        value: false,
                        Icon: Globe,
                        iconClass: 'text-emerald-400',
                        title: 'Public',
                        blurb: 'Anyone can find it.',
                      },
                      {
                        value: true,
                        Icon: Lock,
                        iconClass: 'text-violet-400',
                        title: 'Private',
                        blurb:
                          'Only you and your team can see it. Make it public whenever you are ready.',
                      },
                    ] as const
                  ).map(({ value, Icon, iconClass, title, blurb }) => {
                    const selected = isLaunchPrivate === value;
                    return (
                      <button
                        key={title}
                        type="button"
                        onClick={() => setLaunchPrivate(value)}
                        disabled={creating}
                        aria-pressed={selected}
                        className={`relative p-4 rounded-lg border-2 text-left transition-all ${
                          selected
                            ? 'border-primary bg-primary/5 ring-1 ring-primary/20'
                            : 'border-muted hover:border-muted-foreground/30'
                        } disabled:opacity-50`}
                      >
                        {selected && (
                          <CheckCircle2 className="absolute top-2 right-2 h-4 w-4 text-primary" />
                        )}
                        <Icon className={`h-5 w-5 mb-2 ${iconClass}`} />
                        <p className="text-sm font-bold">{title}</p>
                        <p className="text-[10px] text-muted-foreground mt-1 leading-relaxed">
                          {blurb}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <Button
                size="lg"
                className="w-full"
                onClick={handleCreateUniverse}
                disabled={
                  creating ||
                  isGeneratingCover ||
                  isUploadingCover ||
                  !universeName.trim() ||
                  !description.trim()
                }
              >
                {creating ? (
                  <>
                    <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                    Creating...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-5 w-5 mr-2" />
                    Create Universe
                  </>
                )}
              </Button>
              {allowance && allowance.limit !== null && (
                <p className="text-xs text-muted-foreground text-center">
                  {allowance.remaining} of {allowance.limit} free universes left.{' '}
                  <RouterLink to="/pricing" className="underline">
                    Plans remove the limit
                  </RouterLink>
                </p>
              )}
            </CardContent>
          </Card>

          {/* Preview Panel */}
          <Card className="flex flex-col overflow-hidden">
            <CardContent className="p-0 flex-1 flex flex-col overflow-hidden">
              {/* Preview Image */}
              <div className="relative aspect-video bg-muted overflow-hidden flex-shrink-0">
                {imageUrl ? (
                  <img
                    src={imageUrl}
                    alt="Preview"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                      const fallback =
                        e.currentTarget.parentElement?.querySelector('.img-fallback');
                      if (fallback) (fallback as HTMLElement).style.display = 'flex';
                    }}
                  />
                ) : null}
                <div
                  className="img-fallback absolute inset-0 items-center justify-center bg-gradient-to-br from-violet-500 via-fuchsia-500 to-violet-500"
                  style={{ display: imageUrl ? 'none' : 'flex' }}
                >
                  {imageUrl ? (
                    <div className="text-center">
                      <AlertCircle className="h-8 w-8 text-white/60 mx-auto mb-2" />
                      <p className="text-white/60 text-xs">Image failed to load</p>
                    </div>
                  ) : (
                    <ImageIcon className="h-16 w-16 text-white/40" />
                  )}
                </div>
                <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent" />
                <div className="absolute bottom-0 left-0 right-0 p-6">
                  <h3 className="text-2xl font-bold text-white drop-shadow-2xl mb-2">
                    {universeName || 'Your Universe Name'}
                  </h3>
                </div>
              </div>

              {/* Preview Content */}
              <div className="p-6 space-y-4 flex-1 overflow-y-auto">
                <div>
                  <p className="text-xs font-bold text-muted-foreground mb-2 uppercase">About</p>
                  <p className="text-sm text-foreground leading-relaxed">
                    {description ||
                      'Your universe description will appear here. Share the vision and story of your cinematic world...'}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
