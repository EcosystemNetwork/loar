import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EFFECT_CATEGORIES, EFFECT_TEMPLATES } from '../effect-templates';
import { videoModelFromRegistryId } from '@/components/sandbox/constants';

const PUBLIC_DIR = resolve(__dirname, '../../../public');

// Image models verified as image_to_image capable in the server registry.
const IMAGE_EDIT_MODELS = new Set(['nano-banana-2', 'flux-kontext-pro']);

describe('effect templates', () => {
  it('has 20 effects with unique ids', () => {
    expect(EFFECT_TEMPLATES).toHaveLength(20);
    expect(new Set(EFFECT_TEMPLATES.map((t) => t.id)).size).toBe(EFFECT_TEMPLATES.length);
  });

  it('every effect uses a known model for its mode and a known category', () => {
    const cats = new Set(EFFECT_CATEGORIES.map((c) => c.id));
    for (const t of EFFECT_TEMPLATES) {
      expect(cats.has(t.category), t.id).toBe(true);
      if (t.mode === 'video') expect(videoModelFromRegistryId(t.modelId), t.id).not.toBeNull();
      else expect(IMAGE_EDIT_MODELS.has(t.modelId), t.id).toBe(true);
      expect(t.prompt.length, t.id).toBeLessThanOrEqual(2000);
    }
  });

  it('covers all 20 effects with a matching /create/effects/<id>.webp file', () => {
    expect(EFFECT_TEMPLATES).toHaveLength(20);

    for (const t of EFFECT_TEMPLATES) {
      expect(t.image).toBe(`/create/effects/${t.id}.webp`);
      expect(existsSync(resolve(PUBLIC_DIR, `.${t.image}`))).toBe(true);
    }
  });
});
