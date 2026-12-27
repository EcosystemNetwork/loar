/**
 * Storyboard panels drawn by a frontier image API instead of rendered in Blender.
 *
 * Always on the creator's own key, so the provider bills them and LOAR charges
 * nothing. The scene spec becomes one prompt per shot. The first panel is passed
 * back as a reference for the others, to hold faces, clothes and the set steady.
 */
import sharp from 'sharp';
import { redactSecrets } from '../lib/redact-secrets';
import { googleImagenService } from './google-imagen';
import { openAIService, type OpenAIImageSize } from './openai';
import { resolveProviderKey } from './provider-keys/dispatcher';
import type { SceneSpec } from './storyboard3d';

export const FRONTIER = {
  google: { label: 'Nano Banana Pro', model: 'nano-banana-pro-preview' },
  openai: { label: 'GPT Image 1.5', model: 'gpt-image-1.5' },
} as const;
export type FrontierId = keyof typeof FRONTIER;
export const isFrontier = (id: string | undefined): id is FrontierId => !!id && id in FRONTIER;

const ATTEMPTS = 2;
const CALL_TIMEOUT_MS = 150_000;
/** Longest one panel can take. A drawing claim must outlive it. */
export const PANEL_MAX_MS = ATTEMPTS * CALL_TIMEOUT_MS + 60_000;

const LOOK: Record<string, string> = {
  color: 'A cinematic film still in full colour, natural lighting and materials.',
  clay: 'An untextured grey clay 3D render, as in a previsualisation.',
  noir: 'A high-contrast black and white film noir still.',
};

const words = (v: unknown) => String(v ?? '').replace(/_/g, ' ');
type Item = Record<string, any>;

/** What one shot looks like, in words, from the scene spec. */
export function shotPrompt(spec: SceneSpec, index: number, hasReference: boolean): string {
  const shot = spec.shots[index] as Item;
  const cast = (spec.characters as Item[] | undefined) ?? [];
  const props = (spec.props as Item[] | undefined) ?? [];
  const name = (id: unknown) => {
    const c = cast.find((x) => x.id === id);
    return words(c?.name || id);
  };
  // Poses and seats carry over from earlier shots, as they do in the 3D scene.
  const state = new Map<string, Item>();
  for (const s of spec.shots.slice(0, index + 1) as Item[]) {
    for (const [id, change] of Object.entries((s.blocking as Item) ?? {})) {
      state.set(id, { ...state.get(id), ...(change as Item) });
    }
  }
  const person = (c: Item) => {
    const now = { ...c, ...state.get(c.id) };
    const colors = c.colors ?? {};
    return [
      `${name(c.id)}: ${words(c.build ?? 'average')} build`,
      c.hair && `${words(c.hair)}${/hat|hood|bald/.test(c.hair) ? '' : ' hair'}`,
      colors.hair && `hair colour ${colors.hair}`,
      colors.skin && `skin ${colors.skin}`,
      colors.top && `top ${colors.top}`,
      colors.bottom && `trousers ${colors.bottom}`,
      now.pose && `pose: ${words(now.pose)}`,
    ]
      .filter(Boolean)
      .join(', ');
  };
  const subjects = ((shot.subjects as unknown[]) ?? []).map(name);
  return [
    'Draw one storyboard frame.',
    LOOK[String(spec.style ?? 'color')] ?? LOOK.color,
    `Fill the whole image, composed for a ${spec.aspect ?? '16:9'} frame.`,
    'No text, captions, borders, panel numbers or split panels.',
    hasReference &&
      'The attached image is an earlier frame of the same scene. Keep the same people, clothes, set and light, but use the new camera and action below.',
    `Place: ${words(spec.location ?? 'void')}, ${words(spec.lighting ?? 'day')} light.`,
    props.length > 0 && `Objects in the set: ${props.map((p) => words(p.type)).join(', ')}.`,
    cast.length > 0 && `People in the scene:\n${cast.map((c) => `- ${person(c)}`).join('\n')}`,
    `Camera: ${words(shot.framing ?? 'wide')} shot${subjects.length ? ` on ${subjects.join(' and ')}` : ''}.`,
    shot.description && `Action: ${shot.description}`,
    shot.dialogue &&
      `Someone is saying "${shot.dialogue}". Show it in their faces; do not write it.`,
  ]
    .filter(Boolean)
    .join('\n');
}

const OPENAI_SIZE: Record<string, OpenAIImageSize> = { '1:1': '1024x1024', '9:16': '1024x1536' };

async function call(id: FrontierId, apiKey: string, prompt: string, aspect: string, ref?: Buffer) {
  if (id === 'google') {
    const { images } = await googleImagenService.generate({
      apiKey,
      prompt,
      model: FRONTIER.google.model,
      inputImages: ref && [{ base64: ref.toString('base64'), mimeType: 'image/png' }],
    });
    return images[0]?.base64;
  }
  const opts = {
    apiKey,
    prompt,
    model: FRONTIER.openai.model,
    size: OPENAI_SIZE[aspect] ?? ('1536x1024' as const),
  };
  const out = ref
    ? await openAIService.editImage({ ...opts, image: ref })
    : await openAIService.generateImage(opts);
  return out.all[0]?.b64_json;
}

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** One panel as a PNG in the board's shape. `size` is the 3D panel size for its aspect. */
export async function drawPanel(input: {
  id: FrontierId;
  userId: string;
  spec: SceneSpec;
  index: number;
  size: [number, number];
  reference?: Buffer;
}): Promise<{ png: Buffer; prompt: string }> {
  const { id, spec, index, reference } = input;
  // Looked up each time, so a key removed mid-board stops being used.
  const { apiKey } = await resolveProviderKey(input.userId, id);
  const prompt = shotPrompt(spec, index, !!reference);
  let last: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const b64 = await within(
        CALL_TIMEOUT_MS,
        call(id, apiKey, prompt, String(spec.aspect ?? '16:9'), reference)
      );
      if (!b64) throw new Error('no image came back');
      // The APIs only offer a few shapes, so crop to the one that was asked for.
      const [width, height] = input.size.map((n) => Math.round(n * 1.6));
      const png = await sharp(Buffer.from(b64, 'base64'))
        .resize(width, height, { fit: 'cover' })
        .png()
        .toBuffer();
      return { png, prompt };
    } catch (err) {
      last = err;
      console.warn(
        `[storyboard3d] ${id} shot ${index + 1}, attempt ${attempt}:`,
        redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300)
      );
    }
  }
  throw last;
}
