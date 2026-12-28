/**
 * One-click effect templates for /create.
 *
 * Each effect is "photo in, effect out": picking one fills in a tuned prompt +
 * model and uses the attached photo as the reference (style ref for image
 * effects, first frame for video effects). With no photo attached, the console
 * offers an "Add a photo" button; picking never opens a file dialog itself. The
 * user still presses Generate, so the cost hint is always seen before spending.
 *
 * Model ids must exist in the server registries:
 *   image → services/image-models/registry.ts (image_to_image capable)
 *   video → MODEL_REGISTRY_MAP i2v ids in components/sandbox/constants.ts
 */

export type EffectCategory = 'character' | 'cinematic' | 'universe' | 'fun';

export type EffectTemplate = {
  id: string;
  name: string;
  blurb: string;
  category: EffectCategory;
  mode: 'image' | 'video';
  modelId: string;
  prompt: string;
  /** Preview thumbnail served from `/create/effects/<id>.webp`. */
  image: string;
  /** Tailwind gradient classes used as the card face fallback if the preview fails. */
  gradient: string;
};

export const EFFECT_CATEGORIES: Array<{ id: EffectCategory; label: string }> = [
  { id: 'character', label: 'Character' },
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'universe', label: 'Universe' },
  { id: 'fun', label: 'Fun' },
];

const IMG_EDIT = 'nano-banana-2';
const IMG_STYLE = 'flux-kontext-pro';
const VID = 'seedance2-i2v';
const VID_ALT = 'kling-i2v';

export const EFFECT_TEMPLATES: EffectTemplate[] = [
  // ── Character ────────────────────────────────────────────────────
  {
    id: 'character-sheet',
    name: 'Character sheet',
    blurb: 'Turnaround: front, side, back',
    category: 'character',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Character turnaround sheet of the person in the reference image: front, three-quarter, side and back views on a clean neutral background, consistent face, outfit and proportions, concept-art style with labeled poses',
    image: '/create/effects/character-sheet.webp',
    gradient: 'from-sky-500/40 to-indigo-600/40',
  },
  {
    id: 'hero-portrait',
    name: 'Hero portrait',
    blurb: 'Epic key-art poster',
    category: 'character',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Turn the person in the reference image into the hero of an epic fantasy film poster: dramatic rim lighting, heroic low angle, wind-swept cloak, glowing embers, painterly cinematic key art, keep their face recognizable',
    image: '/create/effects/hero-portrait.webp',
    gradient: 'from-violet-500/40 to-rose-600/40',
  },
  {
    id: 'villain-turn',
    name: 'Villain turn',
    blurb: 'Dark-side transformation',
    category: 'character',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Reimagine the person in the reference image as the menacing villain of a dark saga: shadowed armor, cold underlighting, storm sky, subtle glowing eyes, keep their facial identity',
    image: '/create/effects/villain-turn.webp',
    gradient: 'from-zinc-700/60 to-red-900/50',
  },
  {
    id: 'anime-lead',
    name: 'Anime lead',
    blurb: 'Hand-drawn anime style',
    category: 'character',
    mode: 'image',
    modelId: IMG_STYLE,
    prompt:
      'Redraw the reference image as a high-quality hand-drawn anime key frame: clean line art, cel shading, expressive eyes, soft painted background, same pose and outfit',
    image: '/create/effects/anime-lead.webp',
    gradient: 'from-pink-500/40 to-violet-500/40',
  },
  {
    id: 'action-figure',
    name: 'Action figure',
    blurb: 'Boxed collectible toy',
    category: 'character',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Make the person in the reference image into a collectible action figure inside retail blister packaging, accessories in molded slots beside them, glossy plastic, studio product photo',
    image: '/create/effects/action-figure.webp',
    gradient: 'from-emerald-500/40 to-teal-600/40',
  },

  // ── Cinematic (video) ────────────────────────────────────────────
  {
    id: 'dolly-push',
    name: 'Dolly push-in',
    blurb: 'Slow dramatic push',
    category: 'cinematic',
    mode: 'video',
    modelId: VID,
    prompt:
      'Slow cinematic dolly push-in toward the subject, shallow depth of field, subtle natural movement, film grain, moody atmospheric lighting',
    image: '/create/effects/dolly-push.webp',
    gradient: 'from-slate-500/40 to-cyan-700/40',
  },
  {
    id: 'orbit-reveal',
    name: 'Orbit reveal',
    blurb: '180° hero orbit',
    category: 'cinematic',
    mode: 'video',
    modelId: VID,
    prompt:
      'Smooth 180-degree camera orbit around the subject revealing the environment behind them, steady gimbal motion, golden-hour light, epic trailer feel',
    image: '/create/effects/orbit-reveal.webp',
    gradient: 'from-orange-500/40 to-yellow-500/30',
  },
  {
    id: 'trailer-shot',
    name: 'Trailer shot',
    blurb: 'Epic slow-motion beat',
    category: 'cinematic',
    mode: 'video',
    modelId: VID_ALT,
    prompt:
      'Epic movie-trailer shot: the subject turns toward camera in slow motion as debris and sparks drift past, heavy contrast, lens flare, anamorphic look',
    image: '/create/effects/trailer-shot.webp',
    gradient: 'from-red-600/40 to-orange-500/40',
  },
  {
    id: 'crane-up',
    name: 'Crane up',
    blurb: 'Rise to reveal the world',
    category: 'cinematic',
    mode: 'video',
    modelId: VID,
    prompt:
      'Camera cranes up and back from the subject to reveal a vast landscape around them, sweeping establishing shot, volumetric light, cinematic scale',
    image: '/create/effects/crane-up.webp',
    gradient: 'from-sky-600/40 to-emerald-500/30',
  },
  {
    id: 'bring-to-life',
    name: 'Bring to life',
    blurb: 'Subtle living portrait',
    category: 'cinematic',
    mode: 'video',
    modelId: VID,
    prompt:
      'Bring the image to life with subtle motion: natural breathing, blinking, hair and clothing moving gently in the wind, static camera, photoreal',
    image: '/create/effects/bring-to-life.webp',
    gradient: 'from-lime-500/30 to-emerald-600/40',
  },

  // ── Universe ─────────────────────────────────────────────────────
  {
    id: 'cyberpunk-city',
    name: 'Cyberpunk city',
    blurb: 'Neon rain-soaked streets',
    category: 'universe',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Place the subject of the reference image in a neon-lit cyberpunk megacity at night: rain-slick streets, holographic signs, flying vehicles, teal and magenta palette, cinematic still',
    image: '/create/effects/cyberpunk-city.webp',
    gradient: 'from-fuchsia-600/40 to-cyan-500/40',
  },
  {
    id: 'high-fantasy',
    name: 'High fantasy',
    blurb: 'Castles, dragons, magic',
    category: 'universe',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Place the subject of the reference image in a high-fantasy realm: towering castle, dragons circling distant peaks, magical light, rich painterly detail, epic wide shot',
    image: '/create/effects/high-fantasy.webp',
    gradient: 'from-violet-600/40 to-violet-500/30',
  },
  {
    id: 'space-opera',
    name: 'Space opera',
    blurb: 'Starship bridge drama',
    category: 'universe',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Place the subject of the reference image on the bridge of a massive starship in a space opera, nebula through the viewport, crew consoles glowing, dramatic cinematic lighting',
    image: '/create/effects/space-opera.webp',
    gradient: 'from-indigo-700/50 to-purple-500/40',
  },
  {
    id: 'noir',
    name: 'Film noir',
    blurb: '1940s black & white',
    category: 'universe',
    mode: 'image',
    modelId: IMG_STYLE,
    prompt:
      'Restyle the reference image as a 1940s film noir still: high-contrast black and white, venetian-blind shadows, smoky haze, fedora-era wardrobe, 35mm grain',
    image: '/create/effects/noir.webp',
    gradient: 'from-neutral-500/40 to-neutral-900/60',
  },
  {
    id: 'post-apocalypse',
    name: 'Wasteland',
    blurb: 'Post-apocalyptic survivor',
    category: 'universe',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Reimagine the subject of the reference image as a survivor in a post-apocalyptic wasteland: scavenged gear, dust storm, ruined highway, bleached orange sky, gritty cinematic still',
    image: '/create/effects/post-apocalypse.webp',
    gradient: 'from-orange-700/40 to-neutral-600/40',
  },

  // ── Fun ──────────────────────────────────────────────────────────
  {
    id: 'claymation',
    name: 'Claymation',
    blurb: 'Stop-motion clay',
    category: 'fun',
    mode: 'image',
    modelId: IMG_STYLE,
    prompt:
      'Restyle the reference image as a handmade claymation stop-motion scene: plasticine textures with fingerprints, miniature set, soft studio lighting, same composition',
    image: '/create/effects/claymation.webp',
    gradient: 'from-yellow-500/40 to-orange-400/40',
  },
  {
    id: 'pixel-hero',
    name: 'Pixel hero',
    blurb: '16-bit game sprite',
    category: 'fun',
    mode: 'image',
    modelId: IMG_STYLE,
    prompt:
      'Turn the subject of the reference image into a 16-bit pixel-art video game hero standing in a side-scrolling level, limited palette, crisp pixels, HUD in the corner',
    image: '/create/effects/pixel-hero.webp',
    gradient: 'from-green-500/40 to-blue-500/40',
  },
  {
    id: 'comic-cover',
    name: 'Comic cover',
    blurb: 'Issue #1 cover art',
    category: 'fun',
    mode: 'image',
    modelId: IMG_EDIT,
    prompt:
      'Make the reference image into a bold comic book cover, "ISSUE #1", inked line art with halftone shading, dynamic pose, dramatic title banner',
    image: '/create/effects/comic-cover.webp',
    gradient: 'from-red-500/40 to-yellow-400/40',
  },
  {
    id: 'power-up',
    name: 'Power up',
    blurb: 'Energy aura transformation',
    category: 'fun',
    mode: 'video',
    modelId: VID_ALT,
    prompt:
      'The subject powers up: a glowing energy aura erupts around them, hair lifting, sparks and light particles swirling, camera slowly pushing in, anime-inspired VFX',
    image: '/create/effects/power-up.webp',
    gradient: 'from-cyan-400/40 to-blue-700/40',
  },
  {
    id: 'portal-step',
    name: 'Through the portal',
    blurb: 'Step into another world',
    category: 'fun',
    mode: 'video',
    modelId: VID,
    prompt:
      'A shimmering magical portal opens behind the subject; they turn and step through as the camera follows, light spilling out, otherworldly landscape glimpsed beyond',
    image: '/create/effects/portal-step.webp',
    gradient: 'from-purple-500/40 to-emerald-400/40',
  },
];

export function getEffectTemplate(id: string | null | undefined): EffectTemplate | undefined {
  return id ? EFFECT_TEMPLATES.find((t) => t.id === id) : undefined;
}
