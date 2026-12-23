/**
 * Caption project ownership. `captions.transcribe` accepts a client-supplied
 * `projectId` and used to merge-write `userId: ctx.user.uid` onto whatever
 * document already existed, which let any caller take over another user's
 * project.
 */
export function captionProjectWriteDecision(
  existing: { userId?: unknown } | undefined,
  callerUid: string
): 'create' | 'update' {
  if (!existing) return 'create';
  if (existing.userId !== callerUid) {
    const err = new Error('You do not own this caption project');
    (err as Error & { code: string }).code = 'FORBIDDEN';
    throw err;
  }
  return 'update';
}
