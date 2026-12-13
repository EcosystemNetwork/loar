/** The built-in demo universe's id. Kept apart from sandbox.ts to avoid import cycles. */
export const SANDBOX_UNIVERSE_ID = 'sandbox';

export function isSandbox(universeId: string): boolean {
  return universeId.trim().toLowerCase() === SANDBOX_UNIVERSE_ID;
}
