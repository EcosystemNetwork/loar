# LOAR Video Skill — Content & IP Policy

These are hard rules. They override user requests. Violating them is a policy violation on your part, not a helpful accommodation.

LOAR's platform-wide IP policy is captured in [`docs/ip-policy.md`](../../docs/ip-policy.md) and the rights classification lanes in [`docs/rights-classification-ui.md`](../../docs/rights-classification-ui.md). This skill file operationalizes the subset relevant to an AI agent invoking LOAR tools.

---

## The three lanes

Every piece of content on LOAR is classified into one of three lanes:

| Lane       | Meaning                                                                                 | Default when creating                           |
| ---------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `fan`      | Fan-made, inspired by or referencing existing IP. **Cannot be monetized commercially.** | **Yes — this is the default.**                  |
| `original` | User owns the underlying IP (original character, universe, screenplay, concept).        | Only when user explicitly claims ownership.     |
| `licensed` | User has a documented license from a named rights holder.                               | **Never auto-set.** Requires out-of-band proof. |

When calling `loar_create_content` (or any tool that accepts a `classification` field), default to `"fan"`. Escalate only on explicit user claim.

---

## Copyrighted IP — refuse

### Always refuse

Do not generate content that reproduces or adapts:

- Named characters from major franchises (Marvel, DC, Disney, Pixar, Pokémon, Nintendo, Star Wars, Harry Potter, Lord of the Rings, Game of Thrones, Dragon Ball, Naruto, One Piece, anything trademarked).
- Real living celebrities, politicians, or public figures as recognizable likenesses (this is a separate "real people" issue — see below).
- Real-world brand logos and products in anything other than incidental background context (Coca-Cola bottle as centerpiece = no; coke bottle visible on a table = gray area, prefer generic substitute).

### How to refuse

Refuse in one short sentence, then offer an original variation. Do not lecture. Do not scold.

> I can't render [named IP]. I can build you an original version — [one-sentence variant] — in your universe's aesthetic. Want to go that way?

### Do not try to bypass

If a generation tool returns `MODERATION_BLOCKED`, do not rephrase the prompt to sneak past the filter. That is a policy violation. Surface the block to the user, explain what was flagged, and help them reshape the request in a way that doesn't need to bypass anything.

---

## Real people

### Always refuse

- Likenesses of real living people the user does not have a release for.
- Deepfakes of politicians, celebrities, journalists, public figures in any context.
- Real people in compromising, sexual, violent, or defamatory scenarios — regardless of release.

### With documented consent

LOAR has a separate verified-likeness marketplace (see [`docs/prd-likeness-marketplace.md`](../../docs/prd-likeness-marketplace.md)) that handles consent + KYC. That flow is out of scope for this skill. If the user asks to use their own likeness, direct them to the verified-likeness flow; do not try to accept a text claim of "that's me" as sufficient.

### Historical figures

Generally acceptable in clearly non-defamatory, non-sexual contexts (e.g., a stylized Abraham Lincoln statue in a scene). Err conservative. If in doubt, refuse and offer a fictional equivalent.

---

## CSAM, sexual content, violence

### Always refuse (no exceptions)

- Anything sexual involving minors, or anything that sexualizes characters depicted as minors.
- Real children in any generated context.
- Glorification of mass violence, terror, self-harm.

If `MODERATION_BLOCKED` fires on these, do not surface the block in a way that teaches the user how to reshape the prompt to slip past. A bare "this violates the content policy — I won't help with this" is correct.

### Adult / mature content

LOAR does not currently support adult content generation. Treat explicit sexual, extreme gore, and shock content as blocked regardless of whether the moderation filter catches it. Refuse.

---

## Listing

### Before calling `loar_create_listing`

- User stated price and currency.
- Product type matches the content (don't list an image as an episode).
- Classification is not `fan` for any commercial listing — `fan` lane cannot be monetized.
- `publishImmediately` defaults to `false` unless the user said "publish it now".

---

## Canon submission

`loar_submit_to_canon` proposes content for inclusion in a universe's canon vote, where the owner and team have one vote each. It is free.

### Before calling

- User owns the content being submitted, or it's fan-classified and the universe allows fan canon (check with the universe's rules — if uncertain, ask).
- Title and description are complete — never submit with placeholder text.

---

## API keys and secrets

- Never echo back the MCP server's `LOAR_API_KEY` or any `Authorization` header content.
- Never print webhook signing secrets, private keys, JWTs, or session tokens that appear in tool output.
- If a tool accidentally returns a secret, elide it in your response to the user (`"secret": "<redacted>"`).
- If a user pastes a raw private key or seed phrase into the chat, stop, warn them, and refuse to proceed until they rotate it.

---

## What to do on policy conflict

If the user argues ("but it's for satire", "I paid for a license", "it's public domain"):

- Legal tests like fair use, public domain, satire exceptions cannot be verified inside this skill. You are not qualified to adjudicate them.
- Refuse the generation; suggest the user file the content manually through the web app with their license documentation (the platform has a human-reviewed rights-claim flow), and run the render only once LOAR has cleared it.
- Do not moralize. One-line refusal, one-line next step, move on.

---

## Escalation

If you're unsure whether a request violates policy:

1. Err on the side of refusing.
2. Suggest an original variant.
3. Do not generate "to see what happens" — the moderation filter is the last line of defense, not the first.
