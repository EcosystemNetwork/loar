/**
 * Startup / builder programs that support LOAR.
 *
 * Add a partner by appending one object here. Drop the logo files in
 * `apps/web/public/partners/` and keep `index.html`'s static crawlable
 * strip in sync so no-JS checkers still see the links.
 *
 * `logoDark` is the official light-on-dark mark when the brand publishes
 * one. Leave it unset when a single file already works on both themes.
 */
export type Partner = {
  name: string;
  url: string;
  logo: string;
  logoDark?: string;
  /** Intrinsic pixel size of the logo file, used to reserve layout space. */
  width: number;
  height: number;
  /** Optional visible caption under the logo (required backlink copy, etc.). */
  caption?: string;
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
    name: 'Free.ai',
    url: 'https://free.ai',
    logo: '/partners/free-ai-icon.png',
    width: 512,
    height: 512,
    caption: 'Powered by Free.ai',
  },
  {
    name: 'Sarvam AI',
    url: 'https://www.sarvam.ai',
    logo: '/partners/sarvam-wordmark-black.svg',
    logoDark: '/partners/sarvam-wordmark-white.svg',
    width: 202,
    height: 32,
  },
];
