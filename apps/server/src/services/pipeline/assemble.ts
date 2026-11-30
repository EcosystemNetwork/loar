/**
 * Pure prompt assembly for a scene.
 *
 * The image and video routers each fold canon into a prompt in a slightly
 * different order. This function follows that same set of operations —
 * universe/gen-config text, wiki context, style-pack composition
 * (`applyStyleToPrompt` from style-pack.ts), identity-lock suffixes, then
 * shot and style presets — so a headless caller gets the string LOAR would
 * have sent, without calling a provider.
 */
import { applyStyleToPrompt as applyStylePack } from '../style-pack';
import {
  applyShotToPrompt,
  applyStyleToPrompt as applyStylePreset,
} from '../scene-controls/styles';
import type { ShotPresetId, StylePresetId } from '../scene-controls/types';
import type { ReferenceSlot } from '../../routers/entities/entities.types';

export const MAX_SCENE_REFERENCES = 8;

export type ReferenceSource =
  | 'reference_bundle'
  | 'visual_descriptor'
  | 'entity_image'
  | 'style_pack'
  | 'gen_config';

export interface SceneReference {
  url: string;
  role: ReferenceSlot;
  entityId: string | null;
  entityName: string | null;
  source: ReferenceSource;
}

export interface AssembleInput {
  sceneDescription: string;
  /** Universe header + wiki / cast block. Prepended as a whole. */
  context: string;
  promptPrefix?: string;
  promptSuffix?: string;
  loreRules?: Array<{ type: string; rule: string }>;
  /** Already-composed style-pack prefix (see composeStyle). */
  stylePrefix: string;
  styleStrength: number;
  negativeAddendum?: string;
  negativePrompts?: string[];
  /** Joined identity-lock sentences, one per subject. */
  lockText?: string;
  stylePresetId?: StylePresetId | null;
  shotId?: ShotPresetId | null;
  references: SceneReference[];
  seed: number | null;
  maxReferences?: number;
}

export interface AssembledPrompt {
  prompt: string;
  negativePrompt: string | null;
  referenceImages: SceneReference[];
  seed: number | null;
}

/**
 * Keep the first image of every entity, then fill up to `cap` in the
 * original order. A scene with several characters should not spend the
 * whole budget on the first subject's extra angles.
 */
export function selectReferenceImages(
  refs: SceneReference[],
  cap = MAX_SCENE_REFERENCES
): SceneReference[] {
  const deduped: SceneReference[] = [];
  const seenUrl = new Set<string>();
  for (const ref of refs) {
    if (!ref.url || seenUrl.has(ref.url)) continue;
    seenUrl.add(ref.url);
    deduped.push(ref);
  }
  if (deduped.length <= cap) return deduped;

  const primary: SceneReference[] = [];
  const rest: SceneReference[] = [];
  const seenEntity = new Set<string>();
  for (const ref of deduped) {
    if (ref.entityId && !seenEntity.has(ref.entityId)) {
      seenEntity.add(ref.entityId);
      primary.push(ref);
    } else {
      rest.push(ref);
    }
  }

  const selected = primary.slice(0, cap);
  for (const ref of rest) {
    if (selected.length >= cap) break;
    selected.push(ref);
  }
  return selected;
}

export function assembleScenePrompt(input: AssembleInput): AssembledPrompt {
  let inner = input.sceneDescription.trim();
  if (input.promptPrefix) inner = `${input.promptPrefix} ${inner}`;
  if (input.promptSuffix) inner = `${inner} ${input.promptSuffix}`;
  if (input.loreRules && input.loreRules.length > 0) {
    const lines = input.loreRules.map((rule) => `${rule.type}: ${rule.rule}`);
    inner = `${inner}\n\nCanon rules:\n${lines.join('\n')}`;
  }

  let prompt = input.context ? `${input.context}\n\n${inner}` : inner;

  const styled = applyStylePack(prompt, undefined, {
    stylePrefix: input.stylePrefix,
    negativeAddendum: '',
    referenceImages: [],
    tags: [],
    appliedStylePackEntityId: null,
    appliedMoodboardEntityId: null,
    strength: input.styleStrength,
  });
  prompt = styled.prompt;

  if (input.lockText) prompt = `${prompt}. ${input.lockText}`;

  if (input.shotId) prompt = applyShotToPrompt(prompt, input.shotId);
  if (input.stylePresetId) prompt = applyStylePreset(prompt, input.stylePresetId);

  const negatives = [input.negativeAddendum ?? '', ...(input.negativePrompts ?? [])]
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  return {
    prompt,
    negativePrompt: negatives.length > 0 ? negatives.join(', ') : null,
    referenceImages: selectReferenceImages(
      input.references,
      input.maxReferences ?? MAX_SCENE_REFERENCES
    ),
    seed: input.seed,
  };
}
