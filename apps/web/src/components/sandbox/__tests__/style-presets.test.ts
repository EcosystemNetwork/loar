import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STYLE_PRESETS } from '../constants';

const PUBLIC_DIR = resolve(__dirname, '../../../../public');

describe('Create style preset previews', () => {
  it('covers all 16 presets with a matching /create/styles/<id>.webp file', () => {
    expect(STYLE_PRESETS).toHaveLength(16);

    for (const preset of STYLE_PRESETS) {
      expect(preset.image).toBe(`/create/styles/${preset.id}.webp`);
      expect(existsSync(resolve(PUBLIC_DIR, `.${preset.image}`))).toBe(true);
    }
  });
});
