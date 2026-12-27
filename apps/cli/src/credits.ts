/** Credit balance and packages. Credits are bought by card on loar.fun. */
import type { LoarClient } from '@loar/mcp-server';

export interface CreditPackage {
  id: string;
  credits: number;
  bonusCredits: number;
  fiatPriceUsd: number;
}

export async function listPackages(client: LoarClient): Promise<CreditPackage[]> {
  const pkgs = await client.query<CreditPackage[] | { packages: CreditPackage[] }>(
    'credits.getPackages'
  );
  return Array.isArray(pkgs) ? pkgs : (pkgs?.packages ?? []);
}

export function getBalance(client: LoarClient): Promise<unknown> {
  return client.query('credits.getBalance');
}
