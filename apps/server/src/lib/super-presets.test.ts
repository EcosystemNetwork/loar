import { describe, expect, it } from 'vitest';
import { getModelById as getVideoModelById } from '../services/video-models';
import { getImageModelById } from '../services/image-models';
import { getModelById as getAudioModelById } from '../services/audio-models';
import { getTtsModelById } from '../services/tts-models';
import { assessKidsPrompt } from './kids-safety';
import {
  SUPER_PRESETS,
  SUPER_PRESET_IDS,
  applyAudioPreset,
  applyImagePreset,
  applyVideoPreset,
  applyVoicePreset,
} from './super-presets';

describe('super presets', () => {
  it('points every bundled model at an enabled registry entry', () => {
    const eleven = getTtsModelById('eleven-v3');
    expect(eleven).toBeTruthy();
    for (const id of SUPER_PRESET_IDS) {
      const preset = SUPER_PRESETS[id];
      for (const modelId of [...preset.video.textToVideo, ...preset.video.imageToVideo]) {
        const model = getVideoModelById(modelId);
        expect(model, modelId).toBeTruthy();
        expect(model?.isEnabled, modelId).toBe(true);
        expect(model?.isVisibleToUsers, modelId).toBe(true);
      }
      for (const modelId of [...preset.image.textToImage, ...preset.image.imageToImage]) {
        const model = getImageModelById(modelId);
        expect(model, modelId).toBeTruthy();
        expect(model?.isEnabled, modelId).toBe(true);
        expect(model?.isVisibleToUsers, modelId).toBe(true);
      }
      for (const modelId of preset.music.modelIds) {
        const model = getAudioModelById(modelId);
        expect(model, modelId).toBeTruthy();
        expect(model?.isEnabled, modelId).toBe(true);
        expect(model?.isVisibleToUsers, modelId).toBe(true);
      }
      expect(eleven?.voices.some((voice) => voice.id === preset.voice.voiceId)).toBe(true);
      expect(preset.video.textToVideo[0]).not.toBe(preset.video.textToVideo[1]);
    }
  });

  it('fills UGC defaults and lets an explicit duration and model win', () => {
    const filled = applyVideoPreset({ prompt: 'show the bottle', preset: 'ugc' });
    expect(filled.selectedModelId).toBe('kling-v3-pro-t2v');
    expect(filled.routingMode).toBe('manual');
    expect(filled.aspectRatio).toBe('9:16');
    expect(filled.durationSec).toBe(5);
    expect(filled.resolution).toBe('720p');
    expect(filled.audio).toBe(true);
    expect(filled.stylePreset).toBe('documentary');
    expect(filled.cameraPreset).toBe('handheld_subtle');
    expect(filled.useReferenceBundle).toBe(true);
    expect(filled.prompt).toEqual(expect.stringContaining('show the bottle'));
    expect(filled.prompt).toEqual(expect.stringContaining('Vertical 9:16'));

    const overridden = applyVideoPreset({
      prompt: 'show the bottle',
      preset: 'ugc',
      durationSec: 10,
      selectedModelId: 'wan25-t2v',
      aspectRatio: '1:1',
    });
    expect(overridden.durationSec).toBe(10);
    expect(overridden.selectedModelId).toBe('wan25-t2v');
    expect(overridden.aspectRatio).toBe('1:1');
  });

  it('uses the reference-to-video model for anime when a start frame is set', () => {
    const filled = applyVideoPreset({
      prompt: 'she turns',
      preset: 'anime',
      startFrameUrl: 'https://example.com/frame.png',
    });
    expect(filled.mode).toBe('image_to_video');
    expect(filled.selectedModelId).toBe('seedance2-ref');
    expect(filled.stylePreset).toBe('anime');
    expect(filled.useReferenceBundle).toBe(true);
  });

  it('forces kids safety and refuses a horror style override', () => {
    const filled = applyVideoPreset({
      prompt: 'a bunny shares a picnic',
      preset: 'kids-stories',
      stylePreset: 'horror',
    });
    expect(filled.safetyProfile).toBe('kids');
    expect(filled.stylePreset).toBe('ghibli');
    expect(filled.negativePrompt).toEqual(expect.stringContaining('photorealistic violence'));
    expect(filled.selectedModelId).toBe('pixverse-v6-t2v');
    expect(filled.audio).toBe(false);
  });

  it('keeps an explicit non-horror kids style', () => {
    const filled = applyVideoPreset({
      prompt: 'a paper boat',
      preset: 'kids-stories',
      stylePreset: 'watercolor',
    });
    expect(filled.stylePreset).toBe('watercolor');
    expect(filled.safetyProfile).toBe('kids');
  });

  it('does not scaffold the same prompt twice', () => {
    const once = applyVideoPreset({ prompt: 'hello', preset: 'sci-fi' });
    const twice = applyVideoPreset(once);
    expect(twice.prompt).toBe(once.prompt);
    expect(once.selectedModelId).toBe('veo31-t2v');
    expect(once.aspectRatio).toBe('16:9');
    expect(once.durationSec).toBe(8);
    expect(once.resolution).toBe('1080p');
  });

  it('respects an explicit auto routing mode', () => {
    const filled = applyVideoPreset({ prompt: 'hello', preset: 'sci-fi', routingMode: 'auto' });
    expect(filled.selectedModelId).toBeUndefined();
    expect(filled.routingMode).toBe('auto');
    expect(filled.aspectRatio).toBe('16:9');
  });

  it('maps image presets and leaves an explicit model alone', () => {
    const filled = applyImagePreset({ prompt: 'a meadow', preset: 'kids-stories' });
    expect(filled.selectedModelId).toBe('seedream-5-direct');
    expect(filled.imageSize).toBe('landscape_16_9');
    expect(filled.safetyProfile).toBe('kids');

    const overridden = applyImagePreset({
      prompt: 'a meadow',
      preset: 'kids-stories',
      model: 'nano-banana-2',
      imageSize: 'square_hd',
    });
    expect(overridden.selectedModelId).toBe('nano-banana-2');
    expect(overridden.imageSize).toBe('square_hd');
  });

  it('fills the narration voice unless the caller passed one', () => {
    const filled = applyVoicePreset({ text: 'once upon a time', preset: 'kids-stories' });
    expect(filled.voiceId).toBe('EXAVITQu4vr4xnSDxMaL');
    expect(filled.modelId).toBe('eleven_v3');
    expect(filled.safetyProfile).toBe('kids');

    const overridden = applyVoicePreset({
      text: 'hey',
      preset: 'ugc',
      voiceId: 'custom-voice',
    });
    expect(overridden.voiceId).toBe('custom-voice');
    expect(overridden.modelId).toBe('eleven_flash_v2_5');
  });

  it('fills the music model and duration', () => {
    const filled = applyAudioPreset({ prompt: 'a quiet theme', preset: 'sci-fi' });
    expect(filled.selectedModelId).toBe('lyria-3-pro-google');
    expect(filled.durationSec).toBe(60);
    expect(filled.prompt).toEqual(expect.stringContaining('epic orchestral'));
  });
});

describe('kids safety', () => {
  it('allows an ordinary storybook prompt', () => {
    expect(assessKidsPrompt('a bunny shares a picnic under a paper tree').ok).toBe(true);
  });

  it('blocks realistic violence, weapons, and horror', () => {
    expect(assessKidsPrompt('a realistic gunfight with blood').ok).toBe(false);
    expect(assessKidsPrompt('the demon was terrifying').ok).toBe(false);
    expect(assessKidsPrompt('a photoshoot of a kitten').ok).toBe(true);
    expect(assessKidsPrompt('a shot of the meadow').ok).toBe(true);
  });
});
