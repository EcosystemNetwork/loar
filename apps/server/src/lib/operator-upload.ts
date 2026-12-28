import type { AuthUser } from './auth';
import { isAdminAddress } from './trpc';

/**
 * True when a site admin is uploading their own file, by session or API key.
 * The upload gate lets these through while no scanner is configured (see
 * `operatorOwned` in upload-gate.ts); a configured scanner still checks them.
 *
 * An admin's relay key can act for someone else (X-Loar-End-User-Address).
 * That file is the end user's, so it gets no exception.
 */
export function isOperatorUpload(user: Pick<AuthUser, 'uid' | 'endUserAddress'>): boolean {
  if (!isAdminAddress(user.uid)) return false;
  return !user.endUserAddress || isAdminAddress(user.endUserAddress);
}
