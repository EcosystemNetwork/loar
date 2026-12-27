import { expect, type Page } from '@playwright/test';

const SERVER = process.env.E2E_SERVER_URL ?? 'http://localhost:3000';
const WEB_ORIGIN = process.env.E2E_WEB_URL ?? 'http://localhost:3001';

export interface TestAccount {
  email: string;
  /** Account ID. Empty until `login` has run. */
  address: string;
}

export const newAccount = (): TestAccount => ({
  email: `e2e-${crypto.randomUUID()}@example.com`,
  address: '',
});

/** Real email sign-in. Outside production the server returns the code it would have emailed. */
export async function login(page: Page, account: TestAccount) {
  const headers = { 'Content-Type': 'application/json', Origin: WEB_ORIGIN };
  const start = await page.request.post(`${SERVER}/auth/email/start`, {
    headers,
    data: { email: account.email },
  });
  expect(start.status(), await start.text()).toBe(200);
  const { _devOtp: code } = await start.json();
  expect(code, 'the server must run with NODE_ENV=development').toBeTruthy();
  const verify = await page.request.post(`${SERVER}/auth/email/verify`, {
    headers,
    data: { email: account.email, code },
  });
  expect(verify.status(), await verify.text()).toBe(200);
  const { address, expiresAt } = await verify.json();
  account.address = address;
  await page.goto('/', { waitUntil: 'commit' });
  await page.evaluate(
    ({ addr, exp }) => {
      localStorage.setItem('siwe-address', addr);
      localStorage.setItem('siwe-expiry', String(exp));
    },
    { addr: address, exp: expiresAt }
  );
}
