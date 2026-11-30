/**
 * x402 client — pay for a 402-gated resource from the agent's OWN wallet.
 *
 * Flow: request → 402 with `accepts[0]` (exact scheme, USDC on Arc) → sign an
 * EIP-3009 TransferWithAuthorization for exactly the asked amount → retry
 * with `X-PAYMENT` → the server (facilitator) settles on-chain and serves.
 * The agent never hands over its key; the platform only relays a signed,
 * single-use, time-boxed authorization.
 */
import type { PrivateKeyAccount } from 'viem/accounts';
export interface PaymentRequirements {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  resource: string;
  payTo: string;
  asset: string;
  maxTimeoutSeconds: number;
  extra?: {
    name: string;
    version: string;
  };
}
export interface X402Result {
  status: number;
  body: unknown;
  paid: boolean;
  requirements?: PaymentRequirements;
}
export declare function chainIdFromNetwork(network: string): number;
export declare function buildPaymentHeader(
  account: PrivateKeyAccount,
  req: PaymentRequirements,
  maxAmountRaw: bigint
): Promise<string>;
/** POST to an x402 resource, paying once if it answers 402. */
export declare function x402Fetch(
  url: string,
  body: unknown,
  account: PrivateKeyAccount,
  maxAmountRaw: bigint
): Promise<X402Result>;
//# sourceMappingURL=x402.d.ts.map
