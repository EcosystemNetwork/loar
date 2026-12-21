/**
 * Public entry point for caption / transcription backends (fal Whisper,
 * AssemblyAI, Deepgram, Groq, Gemini) and the dispatcher that picks one.
 */
export * from './types';
export { falWhisperBackend } from './fal-whisper';
export { assemblyAIBackend } from './assemblyai';
export { deepgramBackend } from './deepgram';
export { groqBackend } from './groq';
export { geminiFlashTranscribeBackend } from './gemini';
export { getBackend, listBackendIds } from './dispatch';
