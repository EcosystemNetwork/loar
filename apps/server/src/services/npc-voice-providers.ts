/**
 * The only providers NPCs speak and listen with. Other audio tools offer more;
 * add one here to offer it for NPCs too.
 */
export const NPC_VOICE_PROVIDERS: readonly string[] = ['elevenlabs', 'cartesia', 'deepgram'];

export const isNpcVoiceProvider = (provider: string | undefined): boolean =>
  !!provider && NPC_VOICE_PROVIDERS.includes(provider);
