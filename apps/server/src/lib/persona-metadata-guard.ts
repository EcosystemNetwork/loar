/**
 * Server-controlled persona fields. Generic entity writes may not change
 * these; only persona.create / persona.update / persona.reviewParody may.
 */
import { TRPCError } from '@trpc/server';

export const PERSONA_SERVER_FIELDS = [
  'origin',
  'parodySubject',
  'parodyDisclaimer',
  'fictionalAffirmation',
  'voiceEntityId',
  'likenessEntityId',
  'threeDAssetUrl',
  'threeDGenerationId',
  'profile',
  'activeVersionId',
  'versionCount',
  'moderationStatus',
  'moderationReviewerUid',
  'moderationNotes',
  'moderationReviewedAt',
] as const;

const SERVER_FIELD_SET = new Set<string>(PERSONA_SERVER_FIELDS);

export function assertPersonaMetadataWritable(
  kind: string | undefined,
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown> | undefined,
  allowServerFields = false
): void {
  if (allowServerFields || kind !== 'persona' || !incoming) return;
  const current = existing ?? {};
  for (const key of Object.keys(incoming)) {
    if (!SERVER_FIELD_SET.has(key)) continue;
    if (JSON.stringify(incoming[key]) !== JSON.stringify(current[key])) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message:
          'Persona moderation and other server-controlled fields can only change through persona review.',
      });
    }
  }
  for (const key of PERSONA_SERVER_FIELDS) {
    if (key in current && !(key in incoming) && incoming !== current) {
      // Replacing the whole metadata object without a server field would drop it.
      if (!(key in incoming)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message:
            'Persona moderation and other server-controlled fields can only change through persona review.',
        });
      }
    }
  }
}

export function collaborationPersonaFieldBlocked(
  kind: string | undefined,
  fieldPath: string
): boolean {
  if (kind !== 'persona') return false;
  const root = fieldPath.split('.')[0] ?? fieldPath;
  return SERVER_FIELD_SET.has(root);
}
