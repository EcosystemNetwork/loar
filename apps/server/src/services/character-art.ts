/**
 * 2D character art: the kinds of picture the 2D Character Studio makes and
 * the prompt for each. Pure module (no I/O) so prompts can be unit-tested.
 */

/** `subCategory` values on the `image` attachments the studio creates. */
export const CHARACTER_ART_KINDS = [
  'portrait',
  'full_body',
  'turnaround',
  'expression_sheet',
  'pose_sheet',
  'outfit',
] as const;
export type CharacterArtKind = (typeof CHARACTER_ART_KINDS)[number];

export const CHARACTER_ART_STYLES = [
  'match',
  'realistic',
  'anime',
  'comic',
  'cartoon',
  'painterly',
  'pixel',
] as const;
export type CharacterArtStyle = (typeof CHARACTER_ART_STYLES)[number];

type ImageSize = 'square_hd' | 'portrait_4_3' | 'landscape_16_9';

interface KindSpec {
  label: string;
  imageSize: ImageSize;
  /** Sheets and outfits redraw an existing character, so they need its art. */
  needsReference: boolean;
  /** Single-figure art that can become the character's cover. */
  canBeCover: boolean;
  brief: string;
}

export const CHARACTER_ART_SPECS: Record<CharacterArtKind, KindSpec> = {
  portrait: {
    label: 'Portrait',
    imageSize: 'square_hd',
    needsReference: false,
    canBeCover: true,
    brief: 'Head-and-shoulders character portrait, one character, facing the viewer',
  },
  full_body: {
    label: 'Full body',
    imageSize: 'portrait_4_3',
    needsReference: false,
    canBeCover: true,
    // Tripo rigs best from this framing, so it doubles as the 3D source.
    brief:
      'Full-body character concept art, one character, head to feet in frame, neutral standing pose with arms slightly away from the body, front view, plain light background',
  },
  turnaround: {
    label: 'Turnaround',
    imageSize: 'landscape_16_9',
    needsReference: true,
    canBeCover: false,
    brief:
      'Character turnaround sheet: the same character drawn full-body four times in a row at equal height, front, three-quarter, side and back views, plain light background',
  },
  expression_sheet: {
    label: 'Expressions',
    imageSize: 'landscape_16_9',
    needsReference: true,
    canBeCover: false,
    brief:
      'Character expression sheet: a two-by-three grid of head shots of the same character, neutral, happy, angry, sad, surprised and determined, plain light background',
  },
  pose_sheet: {
    label: 'Poses',
    imageSize: 'landscape_16_9',
    needsReference: true,
    canBeCover: false,
    brief:
      'Character pose sheet: the same character drawn full-body in four different action poses, evenly spaced, plain light background',
  },
  outfit: {
    label: 'Outfit',
    imageSize: 'portrait_4_3',
    needsReference: true,
    canBeCover: true,
    brief:
      'Full-body character concept art of the same character wearing a new outfit, head to feet in frame, front view, plain light background',
  },
};

const STYLE_TEXT: Record<Exclude<CharacterArtStyle, 'match'>, string> = {
  realistic: 'photorealistic, natural skin and fabric detail',
  anime: 'anime style, clean line art, cel shading',
  comic: 'comic book style, bold inks, flat colors',
  cartoon: 'cartoon style, simple shapes, bright colors',
  painterly: 'painterly concept art, visible brushwork',
  pixel: 'pixel art, limited palette, crisp pixels',
};

export interface CharacterArtPromptInput {
  kind: CharacterArtKind;
  style: CharacterArtStyle;
  name: string;
  description?: string | null;
  /** The creator's own direction, e.g. "winter armor, scar on left cheek". */
  notes?: string;
  hasReference: boolean;
}

const oneLine = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max);

export function buildCharacterArtPrompt(input: CharacterArtPromptInput): string {
  const { kind, style, hasReference } = input;
  const parts = [`${CHARACTER_ART_SPECS[kind].brief}.`, `Character: ${oneLine(input.name, 100)}.`];
  const description = oneLine(input.description ?? '', 600);
  if (description) parts.push(`Description: ${description}.`);
  const notes = oneLine(input.notes ?? '', 600);
  if (notes) parts.push(`Direction: ${notes}.`);
  if (hasReference) {
    parts.push(
      kind === 'outfit'
        ? 'Keep the exact face, hair, body and colors of the character in the reference image; change only the clothes.'
        : 'Keep the exact face, hair, body, clothes and colors of the character in the reference image.'
    );
  }
  if (style !== 'match') parts.push(`Style: ${STYLE_TEXT[style]}.`);
  else if (hasReference) parts.push('Match the art style of the reference image.');
  parts.push('No text, labels, watermark or border.');
  return parts.join(' ');
}
