/**
 * Admin switches for the Cartesia features (/admin/ops), stored flat on
 * `platformConfig/fees`. All default to off, and unlike the kill switches they
 * fail closed: a missing or unreadable config means off.
 */
export const CARTESIA_FLAGS = {
  /** Master switch. Everything below is off while this is off. */
  voices: 'cartesiaVoicesEnabled',
  sceneVoices: 'cartesiaSceneVoicesEnabled',
  delivery: 'cartesiaDeliveryEnabled',
  cloning: 'cartesiaCloningEnabled',
  accents: 'cartesiaAccentsEnabled',
  dubbing: 'cartesiaDubbingEnabled',
  pronunciation: 'cartesiaPronunciationEnabled',
  characterChat: 'cartesiaCharacterChatEnabled',
  captions: 'cartesiaCaptionsEnabled',
  repair: 'cartesiaRepairEnabled',
} as const;

export type CartesiaFeature = keyof typeof CARTESIA_FLAGS;
export type CartesiaConfigKey = (typeof CARTESIA_FLAGS)[CartesiaFeature];
export type CartesiaFeatures = Record<CartesiaFeature, boolean>;

export function resolveCartesiaFeatures(
  cfg: Partial<Record<CartesiaConfigKey, boolean>> | null | undefined
): CartesiaFeatures {
  const master = cfg?.[CARTESIA_FLAGS.voices] === true;
  return Object.fromEntries(
    Object.entries(CARTESIA_FLAGS).map(([feature, key]) => [feature, master && cfg?.[key] === true])
  ) as CartesiaFeatures;
}
