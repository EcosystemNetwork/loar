/**
 * Camera Preset Translation
 *
 * Translates camera presets into provider-specific parameters.
 * - ByteDance/Seedance 2: Uses native camera_control parameters
 * - FAL (Kling, Wan2.5, etc.): Appends prompt fragments
 */

import type { CameraPresetId, CameraIntensity } from './types';
import { CAMERA_PRESETS } from './types';

// ── Prompt-based camera translation (for providers without structured control) ──

const CAMERA_PROMPT_FRAGMENTS: Record<CameraPresetId, Record<CameraIntensity, string>> = {
  locked: {
    subtle: 'static camera, no movement',
    standard: 'completely still camera, locked tripod shot',
    pronounced: 'completely locked camera, zero movement, perfectly static tripod',
  },
  handheld_subtle: {
    subtle: 'very slight handheld camera movement',
    standard: 'subtle handheld camera shake, natural movement',
    pronounced: 'noticeable handheld camera movement, documentary style',
  },
  dolly_in_slow: {
    subtle: 'gentle dolly in',
    standard: 'slow dolly in toward subject',
    pronounced: 'dramatic slow dolly in toward subject, intensifying',
  },
  dolly_in_fast: {
    subtle: 'dolly in toward subject',
    standard: 'fast dolly in, camera pushing forward quickly',
    pronounced: 'very fast dolly in, aggressive camera push toward subject',
  },
  dolly_out_slow: {
    subtle: 'gentle dolly out',
    standard: 'slow dolly out, camera pulling back from subject',
    pronounced: 'dramatic slow dolly out revealing the scene, pulling away',
  },
  dolly_out_fast: {
    subtle: 'dolly out from subject',
    standard: 'fast dolly out, camera pulling back quickly',
    pronounced: 'very fast dolly out, dramatic rapid reveal pulling back',
  },
  pan_left: {
    subtle: 'gentle camera pan to the left',
    standard: 'camera panning left, horizontal sweep',
    pronounced: 'dramatic wide pan to the left, sweeping horizontal movement',
  },
  pan_right: {
    subtle: 'gentle camera pan to the right',
    standard: 'camera panning right, horizontal sweep',
    pronounced: 'dramatic wide pan to the right, sweeping horizontal movement',
  },
  tilt_up: {
    subtle: 'slight camera tilt upward',
    standard: 'camera tilting up, vertical pan upward',
    pronounced: 'dramatic camera tilt upward, revealing the sky',
  },
  tilt_down: {
    subtle: 'slight camera tilt downward',
    standard: 'camera tilting down, vertical pan downward',
    pronounced: 'dramatic camera tilt downward, descending view',
  },
  orbit_left_slow: {
    subtle: 'gentle camera orbit left around subject',
    standard: 'slow orbital camera movement to the left around the subject',
    pronounced: 'dramatic slow orbit left, circling the subject majestically',
  },
  orbit_right_slow: {
    subtle: 'gentle camera orbit right around subject',
    standard: 'slow orbital camera movement to the right around the subject',
    pronounced: 'dramatic slow orbit right, circling the subject majestically',
  },
  orbit_right_fast: {
    subtle: 'camera orbiting right around subject',
    standard: 'fast orbit right, camera circling the subject quickly',
    pronounced: 'very fast orbit right, dynamic spinning camera around subject',
  },
  crane_up: {
    subtle: 'gentle crane shot upward',
    standard: 'crane shot rising up, ascending camera',
    pronounced: 'dramatic crane shot soaring upward, epic ascending reveal',
  },
  crane_down: {
    subtle: 'gentle crane shot downward',
    standard: 'crane shot descending, camera moving down',
    pronounced: 'dramatic crane shot descending, epic lowering reveal',
  },
  whip_pan_right: {
    subtle: 'quick pan right',
    standard: 'whip pan to the right, fast horizontal sweep',
    pronounced: 'extreme whip pan right, blur-speed horizontal camera sweep',
  },
  crash_zoom: {
    subtle: 'quick zoom in toward subject',
    standard: 'crash zoom into subject, sudden aggressive zoom',
    pronounced: 'extreme crash zoom, snap-zoom slamming toward subject',
  },
  walk_up: {
    subtle: 'camera approaching subject on foot',
    standard: 'POV walking forward toward subject, steady human-paced approach',
    pronounced: 'urgent walk-up to subject, hurried POV approach with natural footstep cadence',
  },

  // ── Trick shots ──
  bullet_time: {
    subtle:
      'bullet time effect, action slowed almost to a stop, camera arcs partway around the subject',
    standard:
      'bullet time effect, time frozen mid-action, debris and particles suspended in the air, camera sweeps in a smooth arc around the frozen subject',
    pronounced:
      'extreme bullet time, everything frozen mid-air, droplets and debris hanging motionless, camera whips in a wide 180-degree arc around the frozen subject, matrix-style',
  },
  dolly_zoom: {
    subtle: 'subtle dolly zoom, background gently stretching behind a steady subject',
    standard:
      'dolly zoom vertigo effect, camera pushes in while the lens zooms out, subject stays the same size as the background dramatically stretches and warps',
    pronounced:
      'intense dolly zoom vertigo effect, subject locked in frame while the background violently stretches away, disorienting perspective warp, moment of shock',
  },
  fpv_dive: {
    subtle: 'FPV drone gliding down toward the subject',
    standard:
      'FPV drone shot diving from high above, banking and swooping down fast toward the subject',
    pronounced:
      'aggressive FPV drone dive, plunging vertically from the sky, barrel-rolling and pulling up inches from the subject at high speed',
  },
  orbit_360: {
    subtle: 'camera slowly circling around the subject',
    standard: 'full 360-degree orbit around the subject, smooth continuous circular camera move',
    pronounced:
      'fast full 360-degree orbit around the subject, sweeping spin with motion-blurred background, subject sharp in center',
  },
  fly_through: {
    subtle: 'camera drifting through an opening into the scene',
    standard:
      'camera flies through a narrow opening, a window or gap, emerging smoothly into the scene beyond',
    pronounced:
      'impossible fly-through shot, camera threads through a keyhole, between obstacles and through a window in one continuous move, emerging into the scene',
  },
  snorricam: {
    subtle: 'camera mounted to the subject, slight sway of the background',
    standard:
      'snorricam body-mounted camera, subject face fixed in center of frame while the world behind sways and bounces with their movement',
    pronounced:
      'snorricam rig, subject locked dead center staggering forward, background lurching wildly, disoriented frantic energy',
  },
  earth_zoom_out: {
    subtle: 'camera rising away from the subject into an aerial view',
    standard:
      'continuous zoom out from the subject, rising past rooftops and clouds to a satellite view of the region',
    pronounced:
      'epic continuous zoom out from the subject up through the clouds and atmosphere to a view of the whole Earth from space',
  },
  rack_focus: {
    subtle: 'gentle focus shift from foreground to background',
    standard:
      'rack focus, sharp foreground subject blurs as focus pulls to reveal a second subject in the background, shallow depth of field',
    pronounced:
      'dramatic rack focus, focus snaps from the blurred foreground to a sharp reveal in the background, very shallow depth of field, cinematic bokeh',
  },
  super_dolly: {
    subtle: 'long smooth push in through the scene',
    standard:
      'super dolly shot, long ultra-smooth push in through the whole scene, gliding past foreground objects toward the subject',
    pronounced:
      'super dolly, extremely smooth accelerating push through the scene, gliding past layers of foreground elements, ending tight on the subject',
  },
  crash_zoom_out: {
    subtle: 'quick zoom out from the subject',
    standard: 'snap zoom out from the subject, sudden pull back revealing the surroundings',
    pronounced:
      'extreme crash zoom out, slamming back from a close-up to a wide shot revealing the absurd situation',
  },
  car_mount: {
    subtle: 'camera mounted on a moving vehicle, scenery passing by',
    standard:
      'camera rigged to the side of a speeding car, road and scenery streaking past with motion blur, vehicle steady in frame',
    pronounced:
      'low car-mount camera inches above the asphalt at high speed, road surface streaking, extreme motion blur, vibration and wind',
  },
  head_tracking: {
    subtle: 'camera moving backwards ahead of the walking subject',
    standard:
      'leading tracking shot, camera backs up in front of the subject as they walk, face locked in frame, background flowing past',
    pronounced:
      'tight leading tracking shot, camera retreats just ahead of the subject striding toward lens, face locked in frame, background rushing by',
  },
};

/**
 * Presets whose motion can't be expressed by a native camera control alone
 * (bullet time, dolly zoom…). For these the prompt fragment is always sent,
 * even to providers with structured camera params.
 */
const TRICK_SHOT_IDS: ReadonlySet<CameraPresetId> = new Set(
  (Object.keys(CAMERA_PRESETS) as CameraPresetId[]).filter(
    (id) => CAMERA_PRESETS[id].category === 'trick'
  )
);

export function isTrickShot(preset: CameraPresetId): boolean {
  return TRICK_SHOT_IDS.has(preset);
}

/**
 * Get a prompt fragment describing the camera motion.
 * Used for providers without structured camera control.
 */
export function getCameraPromptFragment(
  preset: CameraPresetId,
  intensity: CameraIntensity = 'standard'
): string {
  return CAMERA_PROMPT_FRAGMENTS[preset]?.[intensity] || '';
}

// ── ByteDance native camera parameters ──

interface ByteDanceCameraParams {
  camera_control?: string;
  camera_speed?: number; // 0-1
}

const BD_CAMERA_MAP: Record<CameraPresetId, { control: string; baseSpeed: number }> = {
  locked: { control: 'static', baseSpeed: 0 },
  handheld_subtle: { control: 'handheld', baseSpeed: 0.2 },
  dolly_in_slow: { control: 'dolly_in', baseSpeed: 0.3 },
  dolly_in_fast: { control: 'dolly_in', baseSpeed: 0.8 },
  dolly_out_slow: { control: 'dolly_out', baseSpeed: 0.3 },
  dolly_out_fast: { control: 'dolly_out', baseSpeed: 0.8 },
  pan_left: { control: 'pan_left', baseSpeed: 0.5 },
  pan_right: { control: 'pan_right', baseSpeed: 0.5 },
  tilt_up: { control: 'tilt_up', baseSpeed: 0.5 },
  tilt_down: { control: 'tilt_down', baseSpeed: 0.5 },
  orbit_left_slow: { control: 'orbit_left', baseSpeed: 0.3 },
  orbit_right_slow: { control: 'orbit_right', baseSpeed: 0.3 },
  orbit_right_fast: { control: 'orbit_right', baseSpeed: 0.8 },
  crane_up: { control: 'crane_up', baseSpeed: 0.5 },
  crane_down: { control: 'crane_down', baseSpeed: 0.5 },
  whip_pan_right: { control: 'whip_pan_right', baseSpeed: 0.9 },
  crash_zoom: { control: 'dolly_in', baseSpeed: 0.95 },
  walk_up: { control: 'dolly_in', baseSpeed: 0.45 },
  // Trick shots: nearest native move; the prompt fragment carries the rest.
  bullet_time: { control: 'orbit_right', baseSpeed: 0.6 },
  dolly_zoom: { control: 'dolly_in', baseSpeed: 0.4 },
  fpv_dive: { control: 'crane_down', baseSpeed: 0.9 },
  orbit_360: { control: 'orbit_right', baseSpeed: 0.7 },
  fly_through: { control: 'dolly_in', baseSpeed: 0.7 },
  snorricam: { control: 'handheld', baseSpeed: 0.5 },
  earth_zoom_out: { control: 'crane_up', baseSpeed: 1.0 },
  rack_focus: { control: 'static', baseSpeed: 0 },
  super_dolly: { control: 'dolly_in', baseSpeed: 0.6 },
  crash_zoom_out: { control: 'dolly_out', baseSpeed: 0.95 },
  car_mount: { control: 'handheld', baseSpeed: 0.3 },
  head_tracking: { control: 'dolly_out', baseSpeed: 0.4 },
};

const INTENSITY_MULTIPLIER: Record<CameraIntensity, number> = {
  subtle: 0.5,
  standard: 1.0,
  pronounced: 1.5,
};

/**
 * Translate camera preset to ByteDance-specific camera parameters.
 */
export function getByteDanceCameraParams(
  preset: CameraPresetId,
  intensity: CameraIntensity = 'standard'
): ByteDanceCameraParams {
  const mapping = BD_CAMERA_MAP[preset];
  if (!mapping) return {};

  const speed =
    Math.round(Math.min(1, mapping.baseSpeed * INTENSITY_MULTIPLIER[intensity]) * 100) / 100;

  return {
    camera_control: mapping.control,
    camera_speed: speed,
  };
}

/**
 * Apply camera preset to a generation request.
 * Returns modified prompt (for prompt-based providers) or extra params (for structured providers).
 */
export function translateCameraPreset(
  provider: string,
  preset: CameraPresetId,
  intensity: CameraIntensity = 'standard'
): {
  promptSuffix: string;
  providerParams: Record<string, any>;
} {
  if (provider === 'bytedance') {
    // ByteDance supports structured camera control. Plain moves need no
    // prompt text; trick shots still need theirs to describe the effect.
    return {
      promptSuffix: isTrickShot(preset) ? getCameraPromptFragment(preset, intensity) : '',
      providerParams: getByteDanceCameraParams(preset, intensity),
    };
  }

  // All other providers: prompt-based
  return {
    promptSuffix: getCameraPromptFragment(preset, intensity),
    providerParams: {},
  };
}
