/**
 * Sepolia ETH faucets that work for a brand-new wallet.
 *
 * Alchemy's faucet (https://www.alchemy.com/faucets/ethereum-sepolia) refuses
 * addresses that don't already hold 0.001 mainnet ETH, so it cannot onboard
 * the email-signup wallets this app creates. Don't send new users there.
 */
export const SEPOLIA_ETH_FAUCETS: { name: string; url: string; note: string }[] = [
  {
    name: 'Google Cloud Web3 faucet',
    url: 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia',
    note: 'Free Sepolia ETH with a Google account. No mainnet ETH required.',
  },
  {
    name: 'PoW Sepolia faucet',
    url: 'https://sepolia-faucet.pk910.de/',
    note: 'No account and no mainnet balance. The page mines a small drip in the browser.',
  },
];

export const PRIMARY_SEPOLIA_FAUCET = SEPOLIA_ETH_FAUCETS[0];
