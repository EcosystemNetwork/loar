/**
 * UI Utility Functions
 *
 * Shared helpers used across the web app's component layer.
 */

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merges Tailwind CSS class names, resolving conflicts via tailwind-merge.
 * Accepts the same argument types as clsx (strings, arrays, objects, conditionals).
 * @param inputs - Class values to merge
 * @returns Deduplicated, conflict-resolved class string
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** True for an account or universe id of the form `0x` + 40 hex. */
export function isEvmAddress(s: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(s);
}

/**
 * Canonicalises a universe id for lookups, query keys, and router params.
 *
 * `0x…` ids are stored in lower case. A few older universes have base58 ids,
 * which are case-sensitive, so anything that isn't `0x` + 40 hex is untouched.
 */
export function normalizeUniverseId(id: string): string {
  return isEvmAddress(id) ? id.toLowerCase() : id;
}
