/**
 * Stricter prompt gate for the kids-stories super preset.
 *
 * This is not a general moderator. It rejects prompts that ask for realistic
 * violence, weapons, sexual content, drugs, or horror when a caller opts into
 * the kids safety profile. Word boundaries avoid false hits like "photoshoot".
 */

export type KidsSafetyCategory =
  | 'graphic violence'
  | 'weapons'
  | 'sexual content'
  | 'drugs'
  | 'horror';

const RULES: { category: KidsSafetyCategory; pattern: RegExp }[] = [
  {
    category: 'graphic violence',
    pattern:
      /\b(blood|gore|guts|entrails|dismember(?:ed|ing|ment)?|decapitat(?:e|ed|ion)|mutilat(?:e|ed|ion)|torture[ds]?|corpse|murder(?:ed|ing|s)?)\b/i,
  },
  {
    category: 'weapons',
    pattern: /\b(guns?|rifles?|pistols?|shotguns?|grenades?|firearms?|bullets?|gunshot)\b/i,
  },
  {
    category: 'weapons',
    pattern: /\b(shoot|shooting|stab|stabbed|stabbing)\b/i,
  },
  {
    category: 'sexual content',
    pattern: /\b(nudes?|naked|sex|sexual|porn|pornography)\b/i,
  },
  {
    category: 'drugs',
    pattern: /\b(cocaine|heroin|meth|marijuana|cannabis)\b/i,
  },
  {
    category: 'horror',
    pattern: /\b(horror|terrifying|nightmare|demon|zombie|scary)\b/i,
  },
];

export function assessKidsPrompt(prompt: string): { ok: true } | { ok: false; message: string } {
  const text = prompt.normalize('NFKC');
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      return {
        ok: false,
        message: `Kids-stories safety blocked this prompt (${rule.category}). Rephrase without realistic violence, weapons, sexual content, drugs, or horror.`,
      };
    }
  }
  return { ok: true };
}
