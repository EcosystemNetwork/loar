/** The audio to transcribe: given directly (a microphone clip) or fetched from its URL. */
import { safeFetch } from '../../lib/url-validator';
import type { CaptionBackendInput } from './types';

export async function openAudio(input: CaptionBackendInput): Promise<Response> {
  if (input.audio) {
    return new Response(new Uint8Array(input.audio.data), {
      headers: { 'content-type': input.audio.mimeType },
    });
  }
  // safeFetch: SSRF validation + IP pinning (no DNS-rebinding window).
  return safeFetch(input.audioUrl, { signal: AbortSignal.timeout(120_000) });
}

/** Providers tell the format from the file name, so an upload needs an extension. */
export function audioFileName(mimeType: string): string {
  const type = mimeType.split(';')[0].trim().toLowerCase();
  const extension = { 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/x-wav': 'wav' }[type];
  const subtype = type.split('/')[1];
  if (extension) return `audio.${extension}`;
  return ['webm', 'ogg', 'wav', 'flac', 'mp4'].includes(subtype) ? `audio.${subtype}` : 'audio.mp3';
}
