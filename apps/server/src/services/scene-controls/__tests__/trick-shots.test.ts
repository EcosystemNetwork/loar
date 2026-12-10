import { describe, it, expect } from 'vitest';
import { CAMERA_PRESETS, type CameraPresetId } from '../types';
import { translateCameraPreset, isTrickShot } from '../camera';
import {
  listViralPresets,
  listAllViralPresets,
  buildViralPresetPrompt,
  getViralPreset,
} from '../viral-presets';
import { getModelById } from '../../video-models/registry';

const ids = Object.keys(CAMERA_PRESETS) as CameraPresetId[];

describe('camera presets', () => {
  it('every preset has a prompt fragment and a native mapping', () => {
    for (const id of ids) {
      const fal = translateCameraPreset('fal', id, 'standard');
      expect(fal.promptSuffix, id).not.toBe('');
      const bd = translateCameraPreset('bytedance', id, 'standard');
      expect(bd.providerParams.camera_control, id).toBeTruthy();
    }
  });

  it('bytedance gets prompt text only for trick shots', () => {
    expect(translateCameraPreset('bytedance', 'dolly_in_slow').promptSuffix).toBe('');
    const bt = translateCameraPreset('bytedance', 'bullet_time', 'pronounced');
    expect(bt.promptSuffix).toMatch(/bullet time/);
    expect(bt.providerParams.camera_control).toBe('orbit_right');
  });

  it('flags trick-category presets', () => {
    expect(isTrickShot('dolly_zoom')).toBe(true);
    expect(isTrickShot('pan_left')).toBe(false);
  });
});

describe('viral presets', () => {
  it('preferred models exist, are enabled, and support the stated resolution', () => {
    for (const p of listAllViralPresets()) {
      if (!p.preferredModel) continue;
      for (const [mode, id] of [
        ['text_to_video', p.preferredModel.t2v],
        ['image_to_video', p.preferredModel.i2v],
      ] as const) {
        const m = getModelById(id);
        expect(m, `${p.id} → ${id}`).toBeDefined();
        expect(m!.mode).toContain(mode);
        expect(m!.supportedResolutions).toContain(p.preferredModel.resolution);
      }
    }
  });

  it('lists trick shots first with a previewUrl field', () => {
    const list = listViralPresets();
    expect(list[0].category).toBe('trick');
    expect(list.every((p) => 'previewUrl' in p)).toBe(true);
  });

  it('builds prompts from user text, demo subject, or image', () => {
    const p = getViralPreset('bullet_time')!;
    expect(buildViralPresetPrompt(p, { userPrompt: 'a cat', hasImage: false })).toContain('a cat');
    expect(buildViralPresetPrompt(p, { hasImage: false })).toContain(p.demoSubject!);
    expect(buildViralPresetPrompt(p, { hasImage: true })).toContain('subject of the image');
  });
});
