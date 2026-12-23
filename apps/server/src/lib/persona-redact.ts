/**
 * Paid persona fields (`systemPrompt`, `redLines`) are likeness-deal content.
 * `get` / `listPublic` / `getVersion` strip them for non-owners; `listVersions`
 * must use the same redaction.
 */
import type { PersonaProfile, PersonaVersion } from '../routers/entities/entities.types';

export function redactPersonaProfile(
  profile: PersonaProfile | undefined
): PersonaProfile | undefined {
  if (!profile) return profile;
  const { systemPrompt: _omitPrompt, redLines: _omitRedLines, ...safeProfile } = profile;
  void _omitPrompt;
  void _omitRedLines;
  return {
    ...safeProfile,
    systemPrompt: '',
    redLines: undefined,
  } as PersonaProfile;
}

export function redactPersonaVersion(version: PersonaVersion): PersonaVersion {
  return {
    ...version,
    profile: redactPersonaProfile(version.profile) as PersonaProfile,
  };
}

export function versionDealAllowsPaidFields(
  deal: { personaVersionIdAtSale?: string },
  version: { id?: string; active?: boolean },
  versionId: string
): boolean {
  if (deal.personaVersionIdAtSale === versionId) return true;
  if (!deal.personaVersionIdAtSale && version.active) return true;
  return false;
}
