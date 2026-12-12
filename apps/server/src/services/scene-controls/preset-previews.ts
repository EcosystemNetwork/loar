/**
 * Preview clips for viral presets, keyed by preset id.
 *
 * Values are paths served by apps/web (public/presets/<id>.mp4) or absolute
 * URLs. Written by scripts/gen-preset-previews.ts — edit by hand only to
 * remove an entry. Presets without an entry render a text-only card.
 */
export const PRESET_PREVIEWS: Record<string, string> = {};
