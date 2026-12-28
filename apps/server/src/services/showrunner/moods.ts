export const MOODS = ['neutral', 'happy', 'sad', 'angry', 'afraid', 'surprised'] as const;
export type Mood = (typeof MOODS)[number];
export const MOOD_SHAPE = MOODS.map((m) => `"${m}"`).join(' | ');
