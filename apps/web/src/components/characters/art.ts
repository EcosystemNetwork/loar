/**
 * Picture kinds and styles offered by the 2D Character Studio, and grouping of
 * a character's image attachments by kind. Ids match the server's
 * services/character-art.ts (type-checked through the tRPC input).
 */
import type { MediaAttachment } from '@/hooks/useMediaAttachments';
import type { trpcClient } from '@/utils/trpc';

type GenerateInput = Parameters<typeof trpcClient.characterArt.generate.mutate>[0];
export type ArtKind = GenerateInput['kind'];
export type ArtStyle = NonNullable<GenerateInput['style']>;

export const ART_KINDS: ReadonlyArray<{
  id: ArtKind;
  label: string;
  hint: string;
  placeholder: string;
  /** Drawn from the cover art, so it needs one. */
  needsCover: boolean;
}> = [
  {
    id: 'full_body',
    label: 'Full body',
    hint: 'Best source for 3D',
    placeholder: 'Tall ranger, green cloak, longbow on her back',
    needsCover: false,
  },
  {
    id: 'portrait',
    label: 'Portrait',
    hint: 'Head and shoulders',
    placeholder: 'Scar on left cheek, soft window light',
    needsCover: false,
  },
  {
    id: 'turnaround',
    label: 'Turnaround',
    hint: 'Front, side and back',
    placeholder: 'Show the quiver from the back',
    needsCover: true,
  },
  {
    id: 'expression_sheet',
    label: 'Expressions',
    hint: 'Six moods',
    placeholder: 'Make the angry face subtle',
    needsCover: true,
  },
  {
    id: 'pose_sheet',
    label: 'Poses',
    hint: 'Four action poses',
    placeholder: 'Drawing a bow, running, crouching, resting',
    needsCover: true,
  },
  {
    id: 'outfit',
    label: 'Outfit',
    hint: 'Same face, new clothes',
    placeholder: 'Winter armor with a fur collar',
    needsCover: true,
  },
];

export const ART_STYLES: ReadonlyArray<{ id: ArtStyle; label: string }> = [
  { id: 'match', label: 'Match current style' },
  { id: 'realistic', label: 'Realistic' },
  { id: 'anime', label: 'Anime' },
  { id: 'comic', label: 'Comic' },
  { id: 'cartoon', label: 'Cartoon' },
  { id: 'painterly', label: 'Painterly' },
  { id: 'pixel', label: 'Pixel art' },
];

export interface ArtGroup {
  id: ArtKind | 'other';
  label: string;
  items: MediaAttachment[];
}

/** Image attachments by kind, in picker order; anything else goes to "Other pictures". */
export function groupArt(attachments: MediaAttachment[]): ArtGroup[] {
  const images = attachments.filter((a) => a.category === 'image' && a.url);
  const known = new Set<string>(ART_KINDS.map((k) => k.id));
  return [
    ...ART_KINDS.map((k) => ({
      id: k.id,
      label: k.label,
      items: images.filter((a) => a.subCategory === k.id),
    })),
    {
      id: 'other' as const,
      label: 'Other pictures',
      items: images.filter((a) => !a.subCategory || !known.has(a.subCategory)),
    },
  ].filter((g) => g.items.length > 0);
}
