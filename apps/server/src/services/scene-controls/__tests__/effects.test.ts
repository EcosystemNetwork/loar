import { describe, it, expect } from 'vitest';
import {
  listAllEffects,
  listEffects,
  getEffect,
  buildEffectPrompt,
  prefersShortPrompt,
} from '../effects';

describe('effects catalog', () => {
  it('has unique ids and lists every effect', () => {
    const all = listAllEffects();
    expect(all.length).toBeGreaterThanOrEqual(40);
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
    expect(listEffects()).toHaveLength(all.length);
  });

  it('keeps short forms short and every effect complete', () => {
    for (const e of listAllEffects()) {
      expect(e.beats.length).toBeGreaterThan(e.short.length);
      expect(e.short.length).toBeLessThan(120);
      expect(e.demoSubject).toBeTruthy();
    }
  });
});

describe('buildEffectPrompt', () => {
  const inflate = getEffect('inflate')!;
  const hug = getEffect('hug')!;

  it('anchors image-to-video on the subject in the image', () => {
    const p = buildEffectPrompt(inflate, { hasImage: true });
    expect(p.startsWith('The subject in the image.')).toBe(true);
    expect(p).toContain(inflate.beats);
    expect(p).not.toContain('Sound:');
  });

  it('uses the pair phrasing for two-person effects', () => {
    expect(buildEffectPrompt(hug, { hasImage: true })).toMatch(/^The two people in the image\./);
  });

  it('uses the user subject or demo subject for text-to-video', () => {
    expect(buildEffectPrompt(inflate, { hasImage: false })).toContain(inflate.demoSubject);
    expect(buildEffectPrompt(inflate, { hasImage: false, userPrompt: 'a pug' })).toMatch(
      /^a pug\./
    );
  });

  it('adds a sound cue only for audio-capable models with audio on', () => {
    const audioModel = { provider: 'pollo', qualityTier: 'premium' as const, supportsAudio: true };
    expect(
      buildEffectPrompt(inflate, { hasImage: true, audio: true, model: audioModel })
    ).toContain('Sound:');
    expect(
      buildEffectPrompt(inflate, { hasImage: true, audio: false, model: audioModel })
    ).not.toContain('Sound:');
  });

  it('switches to the short form for draft and local models', () => {
    const draft = { provider: 'fal', qualityTier: 'draft' as const };
    expect(prefersShortPrompt(draft)).toBe(true);
    expect(prefersShortPrompt({ provider: 'comfyui' })).toBe(true);
    expect(prefersShortPrompt(undefined)).toBe(false);
    const p = buildEffectPrompt(inflate, { hasImage: true, model: draft });
    expect(p).toContain(inflate.short);
    expect(p).not.toContain(inflate.beats);
  });
});
