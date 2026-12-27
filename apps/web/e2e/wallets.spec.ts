/** /settings/wallets — both wallets, their assets, failures and settings. */
import { test, expect, TEST_WALLET } from './fixtures';
import type { Page } from '@playwright/test';

const SOL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const list = (items: unknown[], error = false) => ({ items, error, truncated: false });
const token = (name: string, symbol: string, amount: string, address: string | null = null) => ({
  name,
  symbol,
  amount,
  address,
  isNative: !address,
});

const overview = (solanaTokensFail = false) => ({
  wallets: [
    {
      role: 'primary',
      network: 'sepolia',
      address: TEST_WALLET,
      managed: true,
      tokens: list([
        token('Ether', 'ETH', '0.052'),
        token('LOAR', 'LOAR', '12500', '0x1111111111111111111111111111111111111111'),
        token('Dust', 'DUST', '0', '0x2222222222222222222222222222222222222222'),
      ]),
      nfts: list([{ name: 'Episode', tokenId: '7', contract: TEST_WALLET, amount: '1' }]),
    },
    {
      role: 'solana',
      network: 'solana-devnet',
      address: SOL,
      managed: true,
      tokens: list(solanaTokensFail ? [] : [token('Solana', 'SOL', '1.25')], solanaTokensFail),
      nfts: list([]),
    },
  ],
  solanaUnavailable: false,
  swapUnavailable: false,
});

/** Answer batched tRPC calls; `wallets: null` makes that call fail. */
async function mockApi(page: Page, wallets: unknown) {
  await page.route('**/api/solana/wallet', (route) =>
    route.fulfill({ json: { walletId: 'w', address: SOL, cluster: 'devnet' } })
  );
  await page.route('**/trpc/**', (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split('/trpc/')[1].split(',');
    const results = names.map((name) => {
      if (name === 'portfolio.wallets' && wallets === null) {
        return {
          error: { message: 'down', code: -32603, data: { code: 'BAD_REQUEST', httpStatus: 400 } },
        };
      }
      const data: Record<string, unknown> = {
        'portfolio.wallets': wallets,
        'revenue.getOnchainBalances': {
          supported: true,
          claimableEth: '0.01',
          pendingWithdrawalsEth: '0',
          claimableLoar: '0',
          loarBalance: '12500',
        },
        'profiles.me': { visibility: 'public', web3Enabled: false },
      };
      return { result: { data: data[name] ?? null } };
    });
    return route.fulfill({ json: url.searchParams.has('batch') ? results : results[0] });
  });
}

test('shows the EVM and Solana wallets with their assets', async ({ authedPage: page }) => {
  await mockApi(page, overview());
  await page.goto('/settings/wallets');
  await expect(page.getByText(TEST_WALLET, { exact: true })).toBeVisible();
  await expect(page.getByText(SOL, { exact: true })).toBeVisible();
  await expect(page.getByText('12,500 LOAR')).toBeVisible();
  await expect(page.getByText('1.25 SOL')).toBeVisible();
  await expect(page.getByText('Episode #7')).toBeVisible();
  await expect(page.getByText('0.01 ETH')).toBeVisible();
});

test('hides zero balances and remembers the choice', async ({ authedPage: page }) => {
  await mockApi(page, overview());
  await page.goto('/settings/wallets');
  await expect(page.getByText('0 DUST')).toBeVisible();
  await page.getByRole('switch', { name: 'Hide zero balances' }).click();
  await expect(page.getByText('0 DUST')).toBeHidden();
  await page.reload();
  await expect(page.getByText('12,500 LOAR')).toBeVisible();
  await expect(page.getByText('0 DUST')).toBeHidden();
});

test('a failed balance read is not shown as an empty wallet', async ({ authedPage: page }) => {
  await mockApi(page, overview(true));
  await page.goto('/settings/wallets');
  await expect(page.getByText("Tokens couldn't be loaded. Refresh to try again.")).toBeVisible();
  await expect(page.getByText('12,500 LOAR')).toBeVisible();
});

test('still shows both addresses when balances are unavailable', async ({ authedPage: page }) => {
  await mockApi(page, null);
  await page.goto('/settings/wallets');
  await expect(page.getByText("Balances couldn't be loaded. Refresh to try again.")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText(TEST_WALLET, { exact: true })).toBeVisible();
  await expect(page.getByText(SOL, { exact: true })).toBeVisible();
});
