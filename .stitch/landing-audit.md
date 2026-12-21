# LOAR landing page — UI audit & redesign brief (2026-12-17)

Source: live https://loar.fun (signed-out visitor, 1440×900 and 390×844) +
`apps/web/src/routes/index.tsx`, `components/home/HomeSections.tsx`.
Stitch project: "LOAR — Landing Page Redesign" (projects/3592566574921606474).

## Findings (ranked by impact)

1. **Mobile hero is buried.** Cookie banner + bottom nav cover ~30% of the
   viewport; proof posters start below the fold. Banner should be a compact
   one-line bar (or bottom sheet that collapses) and must not stack on the nav.
2. **Hero doesn't show the product.** It's a video/universe studio, but the hero
   is three small static portrait posters. One poster ("Nexus Protocol") has
   baked-in title text cropped to "N / P". Use one full-bleed autoplaying
   muted episode clip (HomeEpisodeVideo already exists) with a "Now playing"
   chip, or 16:9 frames as the code intends.
3. **Broken/empty art kills trust.** "Browse every universe" shows 4 blank
   posters (Greenwood Outlaws, Techno Antichrist, Orange Pills, Monerochan).
   Hide universes without art from visitor-facing rails, or render a
   designed typographic fallback poster (title in Fraunces on a tinted card).
4. **Heavy repetition.** With 12 universes, the same posters appear in hero,
   Top 10, and Browse; New Episodes and For You lead with the same crying-baby
   thumbnails. Top 10 threshold (6) is too low; dedupe across rails; hide
   "For You" ("Picked from universes you've watched") for visitors.
5. **"Remix the community" leads with raw 3D props** (eggs, a robot toy) with
   "3d / Original" badges. To a first-time visitor that reads as random. Move
   it below story content, or lead with characters only.
6. **Weak social proof.** A lone "12 universes" stat. Combine into one proof
   strip (universes · episodes · characters · creators) or drop until numbers
   are meaningful; add a featured-universe spotlight with a creator.
7. **Generic "how it works" cards** (icon-in-a-box ×3). Replace with editorial
   01/02/03 steps, each with a small real product UI crop (wiki, timeline,
   canon vote).
8. **Brand inconsistency.** Purple/blue "LOAR.FUN" logo clashes with the warm
   amber/ivory system. Recolor the wordmark to off-white or amber.
9. **Prompt-first CTA isn't live.** Code's `CreateBanner` has the
   "Describe a world…" prompt input, but production still shows two buttons —
   deploy it, and consider adding the same prompt pill to the hero.
10. **"On-chain" is unexplained.** No line on what owning means (token, canon
    votes, network). Add one sentence + a "For creators / For fans" split.

## Stitch prompt (paste at stitch.withgoogle.com if the MCP keeps timing out)

Desktop landing page for LOAR, an AI studio where creators prompt a story
world, generate video episodes, keep a canon wiki, and launch a token so fans
co-own it. Mood: dark, warm, cinematic, A24-style; the story art is the star.
Not a generic crypto site.

DESIGN SYSTEM: warm near-black bg #17130F, cards #1E1914, text #EEE8DF,
muted #9C9388, amber primary #F08A3C (only CTAs/accents, no purple/blue).
Serif display headlines (Fraunces), DM Sans body. 12px media radius, pill
buttons, no icon-in-box feature cards.

SECTIONS:

1. Slim sticky glass nav: serif wordmark "LOAR", Discover / Create / Wiki /
   Docs, ghost "Sign in", amber pill "Start creating".
2. Full-bleed hero, wide cinematic still (figure before a cosmic portal), left
   dark gradient. Eyebrow "AI CINEMATIC UNIVERSE STUDIO"; headline "Create
   cinematic universes with AI." then amber "Own them on-chain."; one-line
   subhead; amber CTA "Start creating — it's free" + link "Watch a universe ▶".
   Prompt pill "Describe a world…" with Generate and 3 example chips. Corner
   chip "Now playing: Voidborn Saga · Ep 3".
3. Thin proof strip: "12 universes · 140 episodes · 3D characters · canon wikis".
4. How it works: 01 Imagine (wiki card), 02 Generate (video timeline),
   03 Own it together (canon vote card) — big serif numbers + UI thumbnails.
5. Featured universe spotlight: 16:9 player + episode list; title, logline,
   creator, stats, "Watch from Ep 1" / "Remix this universe".
6. Universe shelf: 6 tall 2:3 posters with title, logline, "12 eps" badge.
7. Two panels: "For creators" / "For fans".
8. Closing band over blurred poster collage: "Your universe is one prompt
   away." + large prompt input + amber Generate.
9. Minimal footer.
