/**
 * Effects — model-agnostic subject transformations (inflate, melt, hug,
 * age-up, restyle, …).
 *
 * Viral presets (viral-presets.ts) are *looks*: camera + style + framing.
 * Effects are *events*: something happens to the subject. Each effect is a
 * prompt recipe written as a short timeline (start → change → end state) so
 * any video model, from Seedance and Kling to Veo, Hailuo, Wan or a local
 * ComfyUI graph, can perform it. Nothing here is tied to one provider:
 *
 *   - `beats` is the full description used for capable models.
 *   - `short` is a compressed version for draft-tier / short-prompt models.
 *   - camera / style reuse the existing scene-control primitives, so
 *     provider-specific camera handling (ByteDance native params) still
 *     applies downstream.
 *   - `negative` is sent as negativePrompt where the model accepts one.
 *   - `sound` is appended only when the chosen model generates audio.
 *
 * Pure data + pure functions; no runtime service dependencies.
 */

import type { CameraIntensity, CameraPresetId, StylePresetId } from './types';
import { CAMERA_PRESETS, STYLE_PRESETS } from './types';

export type EffectCategory =
  | 'transform'
  | 'physics'
  | 'together'
  | 'character'
  | 'restyle'
  | 'magic'
  | 'party';

export interface VideoEffect {
  id: string;
  label: string;
  tagline: string;
  category: EffectCategory;
  /** Full timeline of what happens. Written about "the subject". */
  beats: string;
  /** Compressed beats for short-prompt / draft models. */
  short: string;
  camera: CameraPresetId;
  cameraIntensity: CameraIntensity;
  style?: StylePresetId;
  negative?: string;
  /** Appended as a sound cue when the model generates audio. */
  sound?: string;
  /** Effect needs two people in frame (hug, kiss, …). */
  pair?: boolean;
  /** Subject used for text-to-video when the user gives none. */
  demoSubject: string;
  /** Suggested clip length. */
  durationSec: number;
}

const IDENTITY_NEG =
  'identity change, different face, extra limbs, deformed hands, cuts, scene change';

const EFFECTS: VideoEffect[] = [
  // ── Transform: the subject becomes something else ─────────────────
  {
    id: 'inflate',
    label: 'Inflate',
    tagline: 'Puffs up like a balloon and floats away',
    category: 'transform',
    beats:
      'The subject starts to inflate like a balloon: body and limbs swell round and glossy, clothing stretches tight, then they lift off the ground and drift slowly upward, bobbing gently.',
    short: 'the subject inflates like a balloon and floats upward',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'rubbery stretching squeaks, a soft whoosh as they lift off',
    demoSubject: 'a man in a business suit standing in a city plaza',
    durationSec: 5,
  },
  {
    id: 'squish',
    label: 'Squish',
    tagline: 'Pressed flat like soft dough, then springs back',
    category: 'transform',
    beats:
      'A pair of hands presses down on the subject from above; the subject squashes like soft dough, bulging out at the sides, then springs back to shape with a jelly-like wobble.',
    short: 'hands squish the subject like dough, it springs back wobbling',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'soft squelch, springy boing',
    demoSubject: 'a smiling cat sitting on a kitchen table',
    durationSec: 5,
  },
  {
    id: 'melt',
    label: 'Melt',
    tagline: 'Slowly liquefies into a glossy puddle',
    category: 'transform',
    beats:
      'The subject begins to soften and melt from the top down, surfaces turning glossy and dripping like warm wax, until they slump into a shimmering puddle on the floor.',
    short: 'the subject melts like wax into a glossy puddle',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    negative: 'scene change, cuts',
    sound: 'slow dripping, a low wet ooze',
    demoSubject: 'an ice-cream-colored robot standing in a desert at noon',
    durationSec: 5,
  },
  {
    id: 'crumble',
    label: 'Crumble to Dust',
    tagline: 'Disintegrates into drifting ash',
    category: 'transform',
    beats:
      'Starting at the fingertips, the subject breaks apart into fine dust and flakes that peel away and drift off on the wind until nothing remains.',
    short: 'the subject disintegrates into dust that blows away',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: 'explosion, fire, scene change',
    sound: 'dry crackle, a soft wind',
    demoSubject: 'a lone warrior standing on a cliff at dusk',
    durationSec: 5,
  },
  {
    id: 'shatter',
    label: 'Shatter',
    tagline: 'Turns to glass and bursts into shards',
    category: 'transform',
    beats:
      'The subject freezes and turns into clear glass, cracks race across the surface, then they shatter into glittering shards that scatter in slow motion.',
    short: 'the subject turns to glass and shatters in slow motion',
    camera: 'bullet_time',
    cameraIntensity: 'standard',
    negative: 'blood, gore, scene change',
    sound: 'glass cracking, a bright shatter',
    demoSubject: 'a ballerina mid-pose in an empty theater',
    durationSec: 5,
  },
  {
    id: 'statue',
    label: 'Turn to Stone',
    tagline: 'Petrifies into a marble statue',
    category: 'transform',
    beats:
      'Gray stone spreads across the subject from the feet up, skin and clothing hardening into carved marble with fine cracks, until a perfect statue stands still.',
    short: 'the subject turns into a marble statue from the feet up',
    camera: 'orbit_left_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'grinding stone, a low rumble',
    demoSubject: 'a knight raising a sword in a castle courtyard',
    durationSec: 5,
  },
  {
    id: 'liquid_gold',
    label: 'Liquid Gold',
    tagline: 'Coated in molten gold that hardens to a trophy',
    category: 'transform',
    beats:
      'Molten gold pours over the subject from above, flowing over every surface and hardening into a polished, reflective golden sculpture that gleams in the light.',
    short: 'molten gold pours over the subject, hardening into a golden statue',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'thick pouring liquid, a metallic ring',
    demoSubject: 'a basketball player holding a ball overhead',
    durationSec: 5,
  },
  {
    id: 'freeze',
    label: 'Flash Freeze',
    tagline: 'Frost creeps in and encases them in ice',
    category: 'transform',
    beats:
      'Frost crystals creep across the subject, breath turns to vapor, and a block of clear blue ice forms around them, locking them in place.',
    short: 'frost spreads and the subject is frozen inside a block of ice',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'crackling ice, a cold wind',
    demoSubject: 'a hiker on a snowy mountain ridge',
    durationSec: 5,
  },
  {
    id: 'plush',
    label: 'Plushify',
    tagline: 'Becomes a soft stuffed toy',
    category: 'transform',
    beats:
      'The subject softens into a fuzzy plush toy version of themselves: felt texture, stitched seams, button details and slightly oversized head, then gives a cute little bounce.',
    short: 'the subject becomes a cute plush toy and bounces',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: 'scene change, horror',
    sound: 'soft fabric rustle, a squeaky toy squeak',
    demoSubject: 'a corgi sitting on a sofa',
    durationSec: 5,
  },
  {
    id: 'figurine',
    label: 'Collectible Figure',
    tagline: 'Shrinks into a boxed collectible on a desk',
    category: 'transform',
    beats:
      'The camera pulls back as the subject shrinks into a detailed painted collectible figurine standing on a desk, with a display box and packaging artwork beside it.',
    short: 'the subject becomes a small collectible figurine on a desk',
    camera: 'dolly_out_slow',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    demoSubject: 'a samurai in red armor',
    durationSec: 5,
  },
  {
    id: 'cake_reveal',
    label: "It's Cake",
    tagline: 'A knife slices through: it was cake all along',
    category: 'transform',
    beats:
      'A knife enters the frame and slices cleanly through the subject, revealing layers of sponge cake and frosting inside; the slice is lifted away.',
    short: 'a knife slices the subject revealing it is made of cake',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: 'blood, gore',
    sound: 'a soft knife slice through frosting',
    demoSubject: 'a vintage leather handbag on a marble counter',
    durationSec: 5,
  },
  {
    id: 'brick_build',
    label: 'Brick Build',
    tagline: 'Rebuilt from snapping toy bricks',
    category: 'transform',
    beats:
      'The subject breaks into colorful plastic toy bricks that tumble apart, then snap back together brick by brick into a blocky toy version of the subject.',
    short: 'the subject breaks into toy bricks and rebuilds as a brick model',
    camera: 'orbit_right_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'plastic bricks clicking and snapping',
    demoSubject: 'a red sports car in a showroom',
    durationSec: 5,
  },

  // ── Physics: forces act on the subject ────────────────────────────
  {
    id: 'levitate',
    label: 'Levitate',
    tagline: 'Rises off the ground, weightless',
    category: 'physics',
    beats:
      'The subject slowly rises off the ground, hair and clothes floating as if underwater, small debris drifting up around them, hovering calmly in the air.',
    short: 'the subject levitates off the ground, hair floating',
    camera: 'crane_up',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'a low hum, airy whoosh',
    demoSubject: 'a monk meditating in a misty bamboo forest',
    durationSec: 5,
  },
  {
    id: 'confetti_burst',
    label: 'Confetti Burst',
    tagline: 'Pops into a cloud of confetti',
    category: 'physics',
    beats:
      'With a sudden pop the subject bursts into a cloud of colorful confetti and streamers that flutter down and settle on the ground.',
    short: 'the subject pops into a cloud of colorful confetti',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: 'blood, gore, fire, smoke',
    sound: 'a party popper bang, fluttering paper',
    demoSubject: 'a birthday clown on a stage',
    durationSec: 5,
  },
  {
    id: 'zero_g',
    label: 'Zero Gravity',
    tagline: 'Gravity switches off for everything',
    category: 'physics',
    beats:
      'Gravity switches off: the subject and every loose object around them lift and tumble slowly through the air, rotating gently in weightless drift.',
    short: 'gravity turns off, the subject and objects float and tumble',
    camera: 'orbit_left_slow',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    sound: 'muffled ambience, soft drifting',
    demoSubject: 'a chef in a busy kitchen',
    durationSec: 5,
  },
  {
    id: 'shrink',
    label: 'Shrink',
    tagline: 'Shrinks to the size of a coin',
    category: 'physics',
    beats:
      'The subject rapidly shrinks while the world stays the same size, until they stand tiny beside giant everyday objects, looking up in surprise.',
    short: 'the subject shrinks tiny next to giant everyday objects',
    camera: 'crane_down',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    demoSubject: 'a woman standing in a living room',
    durationSec: 5,
  },
  {
    id: 'giant',
    label: 'Kaiju Grow',
    tagline: 'Grows taller than the skyline',
    category: 'physics',
    beats:
      'The subject grows enormous, rising past rooftops until they tower over the city skyline, clouds drifting at shoulder height, tiny cars below.',
    short: 'the subject grows giant, towering over the city',
    camera: 'tilt_up',
    cameraIntensity: 'pronounced',
    negative: IDENTITY_NEG,
    sound: 'deep rumbling, distant car alarms',
    demoSubject: 'a golden retriever in a park',
    durationSec: 5,
  },
  {
    id: 'tornado_spin',
    label: 'Whirlwind',
    tagline: 'Caught in a swirling vortex',
    category: 'physics',
    beats:
      'A swirling vortex of wind and leaves forms around the subject, spinning faster, lifting their hair and clothes, then dissipates leaving them standing.',
    short: 'a whirlwind of leaves swirls around the subject',
    camera: 'orbit_360',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    sound: 'roaring wind, rustling leaves',
    demoSubject: 'a wizard in a field at sunset',
    durationSec: 5,
  },

  // ── Together: two subjects interact ───────────────────────────────
  {
    id: 'hug',
    label: 'Hug',
    tagline: 'The two people turn and share a warm hug',
    category: 'together',
    beats:
      'The two people turn toward each other, smile, and step into a warm, natural embrace, holding it for a moment.',
    short: 'the two people turn and hug warmly',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    pair: true,
    demoSubject: 'two old friends reuniting at a train station',
    durationSec: 5,
  },
  {
    id: 'cheek_kiss',
    label: 'Cheek Kiss',
    tagline: 'A sweet kiss on the cheek',
    category: 'together',
    beats:
      'One person leans in and gives the other a gentle kiss on the cheek; the other smiles shyly.',
    short: 'one person kisses the other on the cheek, they smile',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    pair: true,
    demoSubject: 'a couple on a park bench in autumn',
    durationSec: 5,
  },
  {
    id: 'high_five',
    label: 'High Five',
    tagline: 'A big celebratory high five',
    category: 'together',
    beats: 'The two people look at each other, grin, and slap a big high five, laughing.',
    short: 'the two people high five and laugh',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    pair: true,
    sound: 'a crisp hand slap, laughter',
    demoSubject: 'two teammates on a basketball court',
    durationSec: 5,
  },
  {
    id: 'duo_dance',
    label: 'Dance Together',
    tagline: 'The pair breaks into a dance',
    category: 'together',
    beats:
      'The two people take each other’s hands and dance together, spinning and stepping in rhythm, joyful and in sync.',
    short: 'the two people dance together, spinning in sync',
    camera: 'orbit_right_slow',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    pair: true,
    sound: 'upbeat swing music',
    demoSubject: 'a couple in a 1950s diner',
    durationSec: 5,
  },

  // ── Character: the subject changes form ───────────────────────────
  {
    id: 'age_up',
    label: 'Age Up',
    tagline: 'Decades pass in seconds',
    category: 'character',
    beats:
      'The subject ages smoothly over decades: hair grays and thins, wrinkles deepen, posture softens, while their face stays recognizably the same person.',
    short: 'the subject ages smoothly into an elderly version of themselves',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    negative: 'different person, cuts',
    demoSubject: 'a young woman in a sunlit kitchen',
    durationSec: 5,
  },
  {
    id: 'de_age',
    label: 'Younger',
    tagline: 'Rewinds the years back to youth',
    category: 'character',
    beats:
      'The subject grows younger: wrinkles smooth out, hair regains its color and fullness, skin brightens, until a youthful version of the same person remains.',
    short: 'the subject becomes a younger version of themselves',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    negative: 'different person, cuts',
    demoSubject: 'an elderly man reading on a porch',
    durationSec: 5,
  },
  {
    id: 'muscle_up',
    label: 'Muscle Up',
    tagline: 'Flexes into a bodybuilder',
    category: 'character',
    beats:
      'The subject flexes and their muscles swell dramatically into a bodybuilder physique, sleeves straining, then they strike a proud pose.',
    short: 'the subject flexes and bulks up into a bodybuilder',
    camera: 'dolly_in_slow',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    sound: 'fabric straining, a triumphant grunt',
    demoSubject: 'a skinny office worker at a desk',
    durationSec: 5,
  },
  {
    id: 'suit_up',
    label: 'Suit Up',
    tagline: 'Armor assembles plate by plate',
    category: 'character',
    beats:
      'Sleek metallic armor plates fly in and lock onto the subject piece by piece, from boots to chest to helmet, with glowing seams, until they stand fully armored.',
    short: 'futuristic armor assembles onto the subject plate by plate',
    camera: 'orbit_left_slow',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    sound: 'mechanical clanks and servo whirs',
    demoSubject: 'an engineer in a hangar',
    durationSec: 5,
  },
  {
    id: 'wings',
    label: 'Sprout Wings',
    tagline: 'Feathered wings unfurl and lift them',
    category: 'character',
    beats:
      'Large feathered wings unfurl from the subject’s back, stretch wide with a few loose feathers drifting, and beat once to lift them slightly off the ground.',
    short: 'large feathered wings unfurl from the subject’s back',
    camera: 'dolly_out_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'a heavy wing beat, feathers rustling',
    demoSubject: 'a girl standing on a rooftop at dawn',
    durationSec: 5,
  },
  {
    id: 'cyborg',
    label: 'Cyborg Reveal',
    tagline: 'Skin peels back to circuitry',
    category: 'character',
    beats:
      'Glowing seams open across one side of the subject’s face and arm, panels slide back to reveal chrome mechanics and blinking circuitry, eyes flashing blue.',
    short: 'panels open on the subject revealing robotic parts underneath',
    camera: 'dolly_in_slow',
    cameraIntensity: 'standard',
    negative: 'blood, gore, scene change',
    sound: 'servo whine, electronic chirps',
    demoSubject: 'a news anchor at a desk',
    durationSec: 5,
  },
  {
    id: 'beast',
    label: 'Beast Mode',
    tagline: 'Transforms into a fur-covered beast',
    category: 'character',
    beats:
      'Under a full moon the subject hunches as fur spreads over their skin, ears point, and their features stretch into a wolf-like beast, ending with a howl.',
    short: 'the subject transforms into a wolf-like beast and howls',
    camera: 'dolly_in_slow',
    cameraIntensity: 'standard',
    negative: 'gore, blood',
    sound: 'growls rising into a howl',
    demoSubject: 'a hiker on a forest trail at night',
    durationSec: 5,
  },
  {
    id: 'ghost_fade',
    label: 'Ghost Fade',
    tagline: 'Turns translucent and drifts away',
    category: 'character',
    beats:
      'The subject turns pale and translucent, a faint glow outlining them, and slowly drifts backward and fades into the air like mist.',
    short: 'the subject turns translucent like a ghost and fades away',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: 'gore, scene change',
    sound: 'an eerie whisper, a soft chime',
    demoSubject: 'a woman in a Victorian dress in a hallway',
    durationSec: 5,
  },

  // ── Restyle: the world repaints into a look ───────────────────────
  {
    id: 'to_anime',
    label: 'Anime Shift',
    tagline: 'The scene repaints into anime',
    category: 'restyle',
    beats:
      'A wave of light sweeps across the frame and the scene redraws itself as hand-drawn anime, bold line art and cel shading, with the subject’s look and pose preserved.',
    short: 'the scene transforms into anime style, subject preserved',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    style: 'anime',
    negative: IDENTITY_NEG,
    demoSubject: 'a student on a rooftop at sunset',
    durationSec: 5,
  },
  {
    id: 'to_storybook',
    label: 'Storybook Painting',
    tagline: 'Soft hand-painted fantasy film look',
    category: 'restyle',
    beats:
      'The scene softens into a hand-painted fantasy animation look with watercolor skies and gentle wind moving through grass, the subject preserved and breathing calmly.',
    short: 'the scene becomes a soft hand-painted fantasy animation',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    style: 'ghibli',
    negative: IDENTITY_NEG,
    demoSubject: 'a girl with a red umbrella in a meadow',
    durationSec: 5,
  },
  {
    id: 'to_clay',
    label: 'Claymation',
    tagline: 'Everything becomes stop-motion clay',
    category: 'restyle',
    beats:
      'The subject and scene become handmade stop-motion clay figures with visible fingerprints and slightly choppy motion, the subject giving a little wave.',
    short: 'the scene becomes stop-motion claymation, the subject waves',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'claymation',
    negative: IDENTITY_NEG,
    demoSubject: 'a baker in a cozy bakery',
    durationSec: 5,
  },
  {
    id: 'to_3d_toon',
    label: '3D Toon',
    tagline: 'Becomes a big-eyed 3D animated character',
    category: 'restyle',
    beats:
      'The subject transforms into a polished 3D animated feature-film character with soft lighting and expressive big eyes, then smiles at the camera.',
    short: 'the subject becomes a 3D animated movie character and smiles',
    camera: 'dolly_in_slow',
    cameraIntensity: 'subtle',
    style: 'pixar',
    negative: IDENTITY_NEG,
    demoSubject: 'a grandfather fixing a bicycle',
    durationSec: 5,
  },
  {
    id: 'to_comic',
    label: 'Comic Panel',
    tagline: 'Inked and halftoned like a comic book',
    category: 'restyle',
    beats:
      'Ink lines and halftone dots wash over the frame, turning it into a comic book panel with bold shadows, the subject striking a heroic pose.',
    short: 'the scene becomes a comic book panel, the subject poses heroically',
    camera: 'crash_zoom',
    cameraIntensity: 'standard',
    style: 'comic_book',
    negative: IDENTITY_NEG,
    demoSubject: 'a detective on a rainy street',
    durationSec: 5,
  },
  {
    id: 'to_pixel',
    label: '8-Bit',
    tagline: 'Pixelates into a retro video game',
    category: 'restyle',
    beats:
      'The image breaks into chunky pixels and rebuilds as a retro 8-bit video game scene, the subject animated as a pixel sprite that hops once.',
    short: 'the scene pixelates into an 8-bit game, the subject hops as a sprite',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'pixel_art',
    sound: 'chiptune jingle, a jump blip',
    demoSubject: 'a knight in front of a castle',
    durationSec: 5,
  },
  {
    id: 'to_painting',
    label: 'Living Painting',
    tagline: 'Turns into a moving oil painting',
    category: 'restyle',
    beats:
      'Visible brushstrokes spread across the frame until it becomes a classical oil painting in motion, light flickering softly, the subject gently turning their head.',
    short: 'the scene becomes a moving oil painting, the subject turns their head',
    camera: 'locked',
    cameraIntensity: 'subtle',
    style: 'oil_painting',
    negative: IDENTITY_NEG,
    demoSubject: 'a noblewoman by a window',
    durationSec: 5,
  },

  // ── Magic: the world around the subject changes ───────────────────
  {
    id: 'earth_zoom',
    label: 'Earth Zoom Out',
    tagline: 'Pulls back from the subject to orbit',
    category: 'magic',
    beats:
      'Starting close on the subject, the camera pulls back continuously: rooftops, the city, the coastline, then the whole planet glowing in space.',
    short: 'camera pulls back from the subject all the way to space',
    camera: 'earth_zoom_out',
    cameraIntensity: 'pronounced',
    demoSubject: 'a person waving from a rooftop in a coastal city',
    durationSec: 5,
  },
  {
    id: 'portal',
    label: 'Portal Step',
    tagline: 'Steps through a glowing portal',
    category: 'magic',
    beats:
      'A swirling ring of light opens beside the subject; they step through it and the camera follows into a vivid new world on the other side.',
    short: 'the subject steps through a glowing portal into another world',
    camera: 'walk_up',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    sound: 'a humming swirl, a deep whoomp',
    demoSubject: 'a traveler in an alley at night',
    durationSec: 5,
  },
  {
    id: 'hologram',
    label: 'Hologram',
    tagline: 'Flickers into a blue hologram',
    category: 'magic',
    beats:
      'Scan lines sweep over the subject and they flicker into a translucent blue hologram projected from a small disc, glitching briefly before stabilizing.',
    short: 'the subject becomes a flickering blue hologram',
    camera: 'orbit_right_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'electric buzz, a digital glitch',
    demoSubject: 'a general giving orders',
    durationSec: 5,
  },
  {
    id: 'time_freeze',
    label: 'Time Freeze',
    tagline: 'The world stops, only they move',
    category: 'magic',
    beats:
      'Everything around the subject freezes mid-motion, raindrops and people suspended in the air, while the subject alone walks calmly through the frozen moment.',
    short: 'time freezes around the subject who keeps walking',
    camera: 'bullet_time',
    cameraIntensity: 'standard',
    negative: IDENTITY_NEG,
    sound: 'sound drops to silence, a heartbeat',
    demoSubject: 'a man on a crowded street in the rain',
    durationSec: 5,
  },
  {
    id: 'photo_alive',
    label: 'Photo Comes Alive',
    tagline: 'An old photo starts to move',
    category: 'magic',
    beats:
      'The still photo comes to life naturally: the subject blinks, breathes, and gives a small smile, hair and background moving gently, keeping the original photo’s look.',
    short: 'the photo comes alive: the subject blinks, breathes and smiles',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG + ', style change',
    demoSubject: 'a 1920s black-and-white family portrait',
    durationSec: 5,
  },

  // ── Party: celebratory moments ────────────────────────────────────
  {
    id: 'money_rain',
    label: 'Money Rain',
    tagline: 'Cash rains down around them',
    category: 'party',
    beats:
      'Banknotes start raining down around the subject, fluttering through the air as they look up, laugh, and spread their arms.',
    short: 'money rains down around the subject who laughs',
    camera: 'crane_down',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'paper fluttering, cheering',
    demoSubject: 'a rapper in a luxury penthouse',
    durationSec: 5,
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    tagline: 'The sky explodes in color behind them',
    category: 'party',
    beats:
      'Night falls behind the subject and fireworks burst across the sky in bright colors, lighting their face as they turn to watch.',
    short: 'fireworks explode in the sky behind the subject',
    camera: 'dolly_out_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'firework bursts and crackles',
    demoSubject: 'a couple on a riverside promenade',
    durationSec: 5,
  },
  {
    id: 'petal_storm',
    label: 'Petal Storm',
    tagline: 'A swirl of rose petals',
    category: 'party',
    beats:
      'A gust of wind carries a swirl of red rose petals around the subject, catching the light as they drift and settle.',
    short: 'rose petals swirl around the subject in the wind',
    camera: 'orbit_left_slow',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'soft wind, gentle strings',
    demoSubject: 'a bride in a garden',
    durationSec: 5,
  },
  {
    id: 'solo_dance',
    label: 'Dance Break',
    tagline: 'Breaks into a confident dance',
    category: 'party',
    beats:
      'The subject breaks into a confident, rhythmic dance: shoulders, footwork and a spin, staying fully in frame with natural body motion.',
    short: 'the subject breaks into a confident dance with a spin',
    camera: 'locked',
    cameraIntensity: 'subtle',
    negative: IDENTITY_NEG,
    sound: 'upbeat pop beat',
    demoSubject: 'a teenager in a school hallway',
    durationSec: 5,
  },
];

function validateEffects(): void {
  const ids = new Set<string>();
  for (const e of EFFECTS) {
    if (ids.has(e.id)) throw new Error(`Duplicate effect id '${e.id}'`);
    ids.add(e.id);
    if (!(e.camera in CAMERA_PRESETS)) {
      throw new Error(`Effect '${e.id}' references unknown camera '${e.camera}'`);
    }
    if (e.style && !(e.style in STYLE_PRESETS)) {
      throw new Error(`Effect '${e.id}' references unknown style '${e.style}'`);
    }
  }
}
validateEffects();

export function getEffect(id: string): VideoEffect | null {
  return EFFECTS.find((e) => e.id === id) ?? null;
}

export function listEffects(): Array<
  Pick<VideoEffect, 'id' | 'label' | 'tagline' | 'category' | 'pair' | 'durationSec'> & {
    cameraLabel: string;
    styleLabel: string | null;
  }
> {
  return EFFECTS.map((e) => ({
    id: e.id,
    label: e.label,
    tagline: e.tagline,
    category: e.category,
    pair: e.pair,
    durationSec: e.durationSec,
    cameraLabel: CAMERA_PRESETS[e.camera].label,
    styleLabel: e.style ? STYLE_PRESETS[e.style].label : null,
  }));
}

export function listAllEffects(): readonly VideoEffect[] {
  return EFFECTS;
}

/** What we know about the target model when shaping the prompt. All optional: unknown = auto routing. */
export interface EffectModelProfile {
  provider?: string;
  qualityTier?: 'draft' | 'standard' | 'premium';
  supportsAudio?: boolean;
}

/** Providers/tiers that follow short, literal prompts better than long descriptions. */
export function prefersShortPrompt(model?: EffectModelProfile): boolean {
  if (!model) return false;
  return model.qualityTier === 'draft' || model.provider === 'comfyui';
}

/**
 * Build the prompt for an effect, shaped for the target model.
 *
 * Image-to-video anchors on "the subject in the image" so the model keeps the
 * uploaded identity; text-to-video uses the user's subject or the demo one.
 */
export function buildEffectPrompt(
  effect: VideoEffect,
  opts: { userPrompt?: string; hasImage: boolean; audio?: boolean; model?: EffectModelProfile }
): string {
  const user = opts.userPrompt?.trim();
  const subject = opts.hasImage
    ? user
      ? `The subject in the image (${user}).`
      : effect.pair
        ? 'The two people in the image.'
        : 'The subject in the image.'
    : `${user || effect.demoSubject}.`;

  if (prefersShortPrompt(opts.model)) {
    return `${subject} ${effect.short}, one continuous shot.`;
  }

  const parts = [
    subject,
    effect.beats,
    'One continuous shot, no cuts; the subject keeps the same face, body and outfit until the effect changes them.',
  ];
  if (opts.audio && opts.model?.supportsAudio && effect.sound) {
    parts.push(`Sound: ${effect.sound}.`);
  }
  return parts.join(' ');
}
