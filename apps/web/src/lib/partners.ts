/**
 * Startup / builder programs that support LOAR.
 *
 * Add a partner by appending one object here. Drop the logo files in
 * `apps/web/public/partners/` and keep `index.html`'s static crawlable
 * strip in sync so no-JS checkers still see the links.
 *
 * `logoDark` is the official light-on-dark mark when the brand publishes
 * one. Leave it unset when a single file already works on both themes.
 *
 * Free.ai is not in this list: their grant requires the exact
 * acknowledgement line in FREE_AI_ACKNOWLEDGEMENT.
 */
export type Partner = {
  name: string;
  url: string;
  logo: string;
  logoDark?: string;
  /** Intrinsic pixel size of the logo file, used to reserve layout space. */
  width: number;
  height: number;
};

export const PARTNERS: readonly Partner[] = [
  {
    name: 'Nimble',
    url: 'https://www.nimbleway.com',
    logo: '/partners/nimble-logo-black.svg',
    logoDark: '/partners/nimble-logo-white.svg',
    width: 199,
    height: 28,
  },
  {
    name: 'Nebius',
    url: 'https://nebius.com',
    logo: '/partners/nebius-logo.svg',
    width: 131,
    height: 36,
  },
  {
    name: 'Sarvam AI',
    url: 'https://www.sarvam.ai',
    logo: '/partners/sarvam-wordmark-black.svg',
    logoDark: '/partners/sarvam-wordmark-white.svg',
    width: 202,
    height: 32,
  },
  {
    name: 'Cartesia',
    url: 'https://cartesia.ai',
    logo: '/partners/cartesia-startups-primary.svg',
    logoDark: '/partners/cartesia-startups-white.svg',
    width: 311,
    height: 32,
  },
  {
    name: 'Composio',
    url: 'https://composio.dev',
    logo: '/partners/composio-logo-black.svg',
    logoDark: '/partners/composio-logo-white.svg',
    width: 483,
    height: 93,
  },
  {
    name: 'MongoDB',
    url: 'https://www.mongodb.com/startups',
    logo: '/partners/mongodb-logo-slate.svg',
    logoDark: '/partners/mongodb-logo-white.svg',
    width: 1102,
    height: 278,
  },
];

/** Exact Free.ai Startup Grant acknowledgement. Keep `sponsored` on the link. */
export const FREE_AI_ACKNOWLEDGEMENT = {
  href: 'https://free.ai/',
  rel: 'sponsored noopener',
  lead: 'AI tools provided by ',
  name: 'Free.ai',
} as const;
