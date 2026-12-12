/**
 * Viral Presets — Named, branded combinations of camera + style + shot + VFX.
 *
 * Each preset is a single-click "vibe" the creator picks; we resolve it into
 * the four primitives the generation pipeline already accepts
 * (cameraPreset, stylePreset, shotPreset, vfxPresets) and feed it through
 * `applyStyleToPrompt` / `applyShotToPrompt` / `translateCameraPreset` /
 * `buildVfxFilterChain` exactly like a manual pick would.
 *
 * This file is pure data — no runtime dependencies on other services.
 */

import type {
  CameraPresetId,
  CameraIntensity,
  StylePresetId,
  ShotPresetId,
  VfxPresetId,
} from './types';
import { CAMERA_PRESETS, STYLE_PRESETS, SHOT_PRESETS, VFX_PRESETS } from './types';
import { applyShotToPrompt } from './styles';
import { PRESET_PREVIEWS } from './preset-previews';

export type ViralPresetCategory =
  | 'trick'
  | 'action'
  | 'cinematic'
  | 'social'
  | 'noir'
  | 'fantasy'
  | 'horror'
  | 'retro'
  | 'documentary';

export interface ViralPreset {
  id: string;
  label: string;
  tagline: string;
  category: ViralPresetCategory;
  camera: CameraPresetId;
  cameraIntensity: CameraIntensity;
  style: StylePresetId;
  shot: ShotPresetId;
  vfx: VfxPresetId[];
  /** Optional prompt seed appended after style/shot expansion. Use sparingly. */
  promptHint?: string;
  /**
   * Model this look is tuned for (registry ids per mode + a resolution the
   * model supports). Used only if the model is enabled and healthy at request
   * time; otherwise the request falls back to auto routing.
   */
  preferredModel?: { t2v: string; i2v: string; resolution: string };
  /** Default subject for text-to-video when the user gives no prompt. */
  demoSubject?: string;
}

/** Seedance 2 has native camera control and is the cheapest premium model. */
const SEEDANCE = { t2v: 'seedance2-t2v', i2v: 'seedance2-i2v', resolution: '720p' } as const;

const VIRAL_PRESETS: ViralPreset[] = [
  // ── Trick shots ────────────────────────────────────────────────────
  {
    id: 'bullet_time',
    label: 'Bullet Time',
    tagline: 'Freeze the moment mid-air and sweep the camera around it',
    category: 'trick',
    camera: 'bullet_time',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'ms',
    vfx: ['slow_motion'],
    preferredModel: SEEDANCE,
    demoSubject: 'a martial artist mid-leap kicking through a shower of shattered glass',
  },
  {
    id: 'vertigo',
    label: 'Vertigo',
    tagline: 'Dolly zoom — the world stretches while they stand still',
    category: 'trick',
    camera: 'dolly_zoom',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'mcu',
    vfx: ['film_grain'],
    preferredModel: SEEDANCE,
    demoSubject: 'a woman at the end of a long hallway realizing something terrible',
  },
  {
    id: 'fpv_dive',
    label: 'FPV Dive',
    tagline: 'Drone drops out of the sky and swoops onto the subject',
    category: 'trick',
    camera: 'fpv_dive',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'ews',
    vfx: ['speed_ramp'],
    preferredModel: SEEDANCE,
    demoSubject: 'a lone surfer on a giant wave at sunrise',
  },
  {
    id: 'hero_360',
    label: '360 Hero',
    tagline: 'Full spin around your character — instant hero shot',
    category: 'trick',
    camera: 'orbit_360',
    cameraIntensity: 'standard',
    style: 'cinematic',
    shot: 'low_angle',
    vfx: ['lens_flare'],
    preferredModel: SEEDANCE,
    demoSubject: 'an armored warrior standing on a cliff edge, cape blowing',
  },
  {
    id: 'keyhole',
    label: 'Through the Keyhole',
    tagline: 'Fly through the gap and into the scene in one move',
    category: 'trick',
    camera: 'fly_through',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'ws',
    vfx: ['dust_motes'],
    preferredModel: SEEDANCE,
    demoSubject: 'a candlelit ballroom full of dancers seen through an old door',
  },
  {
    id: 'body_cam',
    label: 'Body Cam',
    tagline: 'Rigged to the face — they hold still, the world lurches',
    category: 'trick',
    camera: 'snorricam',
    cameraIntensity: 'pronounced',
    style: 'neo_noir',
    shot: 'cu',
    vfx: ['film_grain'],
    preferredModel: SEEDANCE,
    demoSubject: 'a dazed man stumbling through a crowded neon nightclub',
  },
  {
    id: 'planet_pullback',
    label: 'Planet Pullback',
    tagline: 'From one face to the whole Earth in a single pull',
    category: 'trick',
    camera: 'earth_zoom_out',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'cu',
    vfx: [],
    preferredModel: SEEDANCE,
    demoSubject: 'a girl looking up from a rooftop garden in a big city',
  },
  {
    id: 'focus_reveal',
    label: 'Focus Reveal',
    tagline: 'Rack focus from foreground to the thing they should fear',
    category: 'trick',
    camera: 'rack_focus',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'shallow_focus',
    vfx: ['vignette'],
    preferredModel: SEEDANCE,
    demoSubject: 'a detective in the foreground, a hooded figure appearing in the background',
  },
  {
    id: 'super_dolly',
    label: 'Super Dolly',
    tagline: 'Glide through every layer of the scene to land on the subject',
    category: 'trick',
    camera: 'super_dolly',
    cameraIntensity: 'standard',
    style: 'golden_hour',
    shot: 'ws',
    vfx: ['light_leak'],
    preferredModel: SEEDANCE,
    demoSubject: 'a busy night market, ending on a street-food chef flipping a wok',
  },
  {
    id: 'snap_reveal',
    label: 'Snap Reveal',
    tagline: 'Crash zoom out — the punchline is the wide shot',
    category: 'trick',
    camera: 'crash_zoom_out',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'cu',
    vfx: [],
    preferredModel: SEEDANCE,
    demoSubject: 'a calm man sipping coffee, revealed to be on a raft in a shark-filled ocean',
  },
  {
    id: 'street_racer',
    label: 'Street Racer',
    tagline: 'Car-mount rig, asphalt streaking inches below the lens',
    category: 'trick',
    camera: 'car_mount',
    cameraIntensity: 'pronounced',
    style: 'cyberpunk',
    shot: 'low_angle',
    vfx: ['speed_ramp', 'lens_flare'],
    preferredModel: SEEDANCE,
    demoSubject: 'a matte black sports car tearing through a rainy neon city at night',
  },
  {
    id: 'main_character',
    label: 'Main Character',
    tagline: 'Camera walks backwards ahead of you, face locked in frame',
    category: 'trick',
    camera: 'head_tracking',
    cameraIntensity: 'standard',
    style: 'golden_hour',
    shot: 'mcu',
    vfx: ['film_grain'],
    preferredModel: SEEDANCE,
    demoSubject: 'a confident young woman striding down a city sidewalk at golden hour',
  },

  // ── Looks ──────────────────────────────────────────────────────────
  {
    id: 'neon_pulse',
    label: 'Neon Pulse',
    tagline: 'Rain-slick streets, electric blues, fast push toward the subject',
    category: 'action',
    camera: 'dolly_in_fast',
    cameraIntensity: 'pronounced',
    style: 'cyberpunk',
    shot: 'dutch_tilt',
    vfx: ['lens_flare', 'film_grain'],
  },
  {
    id: 'cctv_heist',
    label: 'CCTV Heist',
    tagline: 'Security-cam grain, locked frame, vignette darkness',
    category: 'documentary',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'documentary',
    shot: 'low_angle',
    vfx: ['vhs_effect', 'vignette'],
    promptHint: 'shot on a ceiling-mounted surveillance camera, fisheye distortion',
  },
  {
    id: 'race_pole',
    label: 'Race Pole',
    tagline: 'Crash zoom, motion blur, victory in the rear-view',
    category: 'action',
    camera: 'crash_zoom',
    cameraIntensity: 'pronounced',
    style: 'cinematic',
    shot: 'ots',
    vfx: ['speed_ramp', 'lens_flare'],
  },
  {
    id: 'red_carpet_flash',
    label: 'Red Carpet Flash',
    tagline: 'Whip-pan, paparazzi strobes, hot lights',
    category: 'social',
    camera: 'whip_pan_right',
    cameraIntensity: 'pronounced',
    style: 'reportage',
    shot: 'mcu',
    vfx: ['light_leak', 'lens_flare'],
    promptHint: 'paparazzi flashes firing, crowd noise',
  },
  {
    id: 'tuscan_reverie',
    label: 'Tuscan Reverie',
    tagline: 'Golden-hour crane down, soft warm light, summer haze',
    category: 'cinematic',
    camera: 'crane_down',
    cameraIntensity: 'standard',
    style: 'golden_hour',
    shot: 'ms',
    vfx: ['film_grain', 'light_leak'],
  },
  {
    id: 'dragon_coil',
    label: "Dragon's Coil",
    tagline: 'Orbiting low-angle reveal, dust motes, mythic scale',
    category: 'fantasy',
    camera: 'orbit_right_fast',
    cameraIntensity: 'pronounced',
    style: 'dark_fantasy',
    shot: 'low_angle',
    vfx: ['dust_motes', 'film_grain'],
  },
  {
    id: 'night_patrol',
    label: 'Night Patrol',
    tagline: 'Locked frame, rain in the lens, neon reflections',
    category: 'noir',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'neo_noir',
    shot: 'ws',
    vfx: ['rain_overlay', 'noir_grade'],
  },
  {
    id: 'vapor_trail',
    label: 'Vapor Trail',
    tagline: 'Slow pull-out, 80s glow, magenta sunset',
    category: 'retro',
    camera: 'dolly_out_slow',
    cameraIntensity: 'standard',
    style: 'vaporwave',
    shot: 'ws',
    vfx: ['light_leak', 'sunset_grade'],
  },
  {
    id: 'found_footage',
    label: 'Found Footage',
    tagline: 'Handheld approach, VHS tracking lines, time-stamp burn-in',
    category: 'horror',
    camera: 'walk_up',
    cameraIntensity: 'pronounced',
    style: 'documentary',
    shot: 'mcu',
    vfx: ['vhs_effect', 'film_grain'],
    promptHint: 'shaky home-camcorder framing, breathing audible',
  },
  {
    id: 'slow_surrender',
    label: 'Slow Surrender',
    tagline: 'Kubrickian push-in on a single face, ECU intensity',
    category: 'cinematic',
    camera: 'dolly_in_slow',
    cameraIntensity: 'pronounced',
    style: 'kubrick',
    shot: 'ecu',
    vfx: ['bleach_bypass', 'film_grain'],
  },
  {
    id: 'apex_stalk',
    label: 'Apex Stalk',
    tagline: 'Over-the-shoulder pursuit, Fincher palette, teal/orange',
    category: 'cinematic',
    camera: 'handheld_subtle',
    cameraIntensity: 'standard',
    style: 'fincher',
    shot: 'ots',
    vfx: ['teal_orange', 'film_grain'],
  },
  {
    id: 'soul_brawl',
    label: 'Soul Brawl',
    tagline: 'Anime crash-zoom, low-angle hero, snap impact',
    category: 'action',
    camera: 'crash_zoom',
    cameraIntensity: 'pronounced',
    style: 'anime',
    shot: 'low_angle',
    vfx: ['speed_ramp', 'lens_flare'],
  },
  {
    id: 'first_light',
    label: 'First Light',
    tagline: 'Crane-up over a waking world, golden glow, ethereal',
    category: 'cinematic',
    camera: 'crane_up',
    cameraIntensity: 'standard',
    style: 'golden_hour',
    shot: 'ews',
    vfx: ['light_leak', 'film_grain'],
  },
  {
    id: 'midnight_confession',
    label: 'Midnight Confession',
    tagline: 'Locked ECU, neon-noir face, smoke and shadow',
    category: 'noir',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'neo_noir',
    shot: 'ecu',
    vfx: ['sunset_grade', 'film_grain'],
  },
  {
    id: 'hyperdrive',
    label: 'Hyperdrive',
    tagline: 'Fast dolly-in, speed ramp, lens flare streak',
    category: 'action',
    camera: 'dolly_in_fast',
    cameraIntensity: 'pronounced',
    style: 'cyberpunk',
    shot: 'mcu',
    vfx: ['speed_ramp', 'lens_flare'],
  },
  {
    id: 'dust_storm',
    label: 'Dust Storm',
    tagline: 'Western pan across the horizon, dust motes, sun-baked',
    category: 'cinematic',
    camera: 'pan_right',
    cameraIntensity: 'standard',
    style: 'western',
    shot: 'ws',
    vfx: ['dust_motes', 'sunset_grade'],
  },
  {
    id: 'reverie_lift',
    label: 'Reverie Lift',
    tagline: "Tilt-shift miniature world, crane-up reveal, bird's-eye dream",
    category: 'cinematic',
    camera: 'crane_up',
    cameraIntensity: 'standard',
    style: 'tilt_shift',
    shot: 'birds_eye',
    vfx: ['bleach_bypass', 'light_leak'],
  },
  {
    id: 'glitch_frame',
    label: 'Glitch in the Frame',
    tagline: 'Crash zoom into a face, digital tear, VHS bleed',
    category: 'horror',
    camera: 'crash_zoom',
    cameraIntensity: 'pronounced',
    style: 'cyberpunk',
    shot: 'cu',
    vfx: ['glitch', 'vhs_effect'],
  },
  {
    id: 'black_box',
    label: 'Black Box',
    tagline: 'Locked CU, deep noir grade, single key light',
    category: 'noir',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'noir',
    shot: 'cu',
    vfx: ['noir_grade', 'film_grain'],
  },
  {
    id: 'festival_haze',
    label: 'Festival Haze',
    tagline: 'Slow pan, golden-hour glow, light leaks',
    category: 'social',
    camera: 'pan_left',
    cameraIntensity: 'standard',
    style: 'golden_hour',
    shot: 'ms',
    vfx: ['light_leak', 'film_grain'],
  },
  {
    id: 'cathedral_drop',
    label: 'Cathedral Drop',
    tagline: 'Crane-down into cosmic dread, low angle, heavy vignette',
    category: 'horror',
    camera: 'crane_down',
    cameraIntensity: 'pronounced',
    style: 'cosmic_horror',
    shot: 'low_angle',
    vfx: ['vignette', 'noir_grade'],
  },
  {
    id: 'race_day',
    label: 'Race Day',
    tagline: 'OTS handheld, crash zoom, speed ramp finish',
    category: 'action',
    camera: 'crash_zoom',
    cameraIntensity: 'pronounced',
    style: 'reportage',
    shot: 'ots',
    vfx: ['speed_ramp', 'lens_flare'],
  },
  {
    id: 'cold_open',
    label: 'Cold Open',
    tagline: 'Fincher locked WS, teal/orange, surgical mood',
    category: 'cinematic',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'fincher',
    shot: 'ws',
    vfx: ['teal_orange', 'film_grain'],
  },
  {
    id: 'studio_confessional',
    label: 'Studio Confessional',
    tagline: 'Locked CU interview, soft vignette, documentary lighting',
    category: 'documentary',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'documentary',
    shot: 'cu',
    vfx: ['vignette', 'film_grain'],
  },
];

/**
 * Throws at module load if any preset references a non-existent primitive id.
 * Catches drift if someone deletes a preset id from types.ts without updating
 * this file. Cheap — runs once on import.
 */
function validateViralPresets(): void {
  for (const p of VIRAL_PRESETS) {
    if (!(p.camera in CAMERA_PRESETS)) {
      throw new Error(`Viral preset '${p.id}' references unknown camera '${p.camera}'`);
    }
    if (!(p.style in STYLE_PRESETS)) {
      throw new Error(`Viral preset '${p.id}' references unknown style '${p.style}'`);
    }
    if (!(p.shot in SHOT_PRESETS)) {
      throw new Error(`Viral preset '${p.id}' references unknown shot '${p.shot}'`);
    }
    for (const v of p.vfx) {
      if (!(v in VFX_PRESETS)) {
        throw new Error(`Viral preset '${p.id}' references unknown vfx '${v}'`);
      }
    }
  }
  const ids = new Set<string>();
  for (const p of VIRAL_PRESETS) {
    if (ids.has(p.id)) throw new Error(`Duplicate viral preset id '${p.id}'`);
    ids.add(p.id);
  }
}
validateViralPresets();

export function getViralPreset(id: string): ViralPreset | null {
  return VIRAL_PRESETS.find((p) => p.id === id) ?? null;
}

export function listViralPresets(): Array<
  Pick<ViralPreset, 'id' | 'label' | 'tagline' | 'category'> & {
    previewUrl: string | null;
    cameraLabel: string;
    styleLabel: string;
    shotLabel: string;
    vfxLabels: string[];
  }
> {
  return VIRAL_PRESETS.map((p) => ({
    id: p.id,
    label: p.label,
    tagline: p.tagline,
    category: p.category,
    previewUrl: PRESET_PREVIEWS[p.id] ?? null,
    cameraLabel: CAMERA_PRESETS[p.camera].label,
    styleLabel: STYLE_PRESETS[p.style].label,
    shotLabel: SHOT_PRESETS[p.shot].label,
    vfxLabels: p.vfx.map((v) => VFX_PRESETS[v].label),
  }));
}

/**
 * Build the text prompt for a preset: the user's prompt (or the preset's
 * demo subject / label), framed by the shot preset, plus the prompt hint.
 * Camera and style are NOT applied here — the generation pipeline applies
 * them from `cameraPreset` / `stylePreset` so provider-specific handling
 * (native camera params) still works.
 */
export function buildViralPresetPrompt(
  preset: ViralPreset,
  opts: { userPrompt?: string; hasImage: boolean }
): string {
  const base =
    opts.userPrompt?.trim() ||
    (opts.hasImage
      ? `the subject of the image, ${preset.tagline.toLowerCase()}`
      : preset.demoSubject || `${preset.label}. ${preset.tagline}`);
  const framed = applyShotToPrompt(base, preset.shot);
  return preset.promptHint ? `${framed}, ${preset.promptHint}` : framed;
}

export function listAllViralPresets(): readonly ViralPreset[] {
  return VIRAL_PRESETS;
}
