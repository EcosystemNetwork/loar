/**
 * Whether visitors can buy credits or a subscription.
 *
 * The client used to hardcode this off, so a configured Stripe account never
 * reached `/pricing`. The stored admin flag still turns purchasing on by
 * itself (for non-card methods). A configured Stripe secret also turns it on,
 * which is what "set the Stripe keys and checkout goes live" needs — the
 * stored default is `false` from the BYOK era.
 *
 * `PURCHASE_ENABLED=false` is the incident kill switch and wins over both.
 */
export function resolvePurchaseEnabled(opts: {
  stored: boolean;
  stripeConfigured: boolean;
  envOverride?: string | undefined;
}): boolean {
  const env = (opts.envOverride ?? '').trim().toLowerCase();
  if (env === 'false' || env === '0' || env === 'off') return false;
  if (env === 'true' || env === '1' || env === 'on') return true;
  return opts.stored || opts.stripeConfigured;
}
