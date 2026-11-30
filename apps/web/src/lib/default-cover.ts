/** Static cover used when a creator doesn't upload or generate one. */
export const DEFAULT_UNIVERSE_COVER_PATH = '/default-universe-cover.svg';

export function defaultUniverseCoverUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${DEFAULT_UNIVERSE_COVER_PATH}`;
  }
  return `https://loar.fun${DEFAULT_UNIVERSE_COVER_PATH}`;
}
