import { describe, expect, it } from 'vitest';
import { usersToCsv, type AdminUserRow } from '../users-csv';

const user: AdminUserRow = {
  address: '0xabc',
  username: 'quiet-comet',
  email: 'me@example.com',
  phone: null,
  recoveryEmail: null,
  method: 'email',
  firstLoginAt: '2026-12-01T00:00:00.000Z',
  lastLoginAt: null,
  loginCount: 2,
};
const row = (over: Partial<AdminUserRow>) => usersToCsv([{ ...user, ...over }]).split('\r\n')[1];

describe('usersToCsv', () => {
  it('writes a header and one line per user', () => {
    expect(usersToCsv([user]).split('\r\n')).toEqual([
      'Email,Phone,Recovery email,Sign-in method,Signed up,Last login,Logins,Username,Account ID',
      'me@example.com,,,email,2026-12-01T00:00:00.000Z,,2,quiet-comet,0xabc',
    ]);
  });

  it('keeps phone numbers as they are', () => {
    expect(row({ phone: '+15550100000' })).toContain(',+15550100000,');
  });

  it('stops an email from running as a spreadsheet formula', () => {
    expect(row({ email: '=cmd()@x.com' })).toMatch(/^'=cmd\(\)@x\.com,/);
    expect(row({ email: '+1+2@x.com' })).toMatch(/^'\+1\+2@x\.com,/);
  });

  it('quotes commas and quotes', () => {
    expect(row({ email: 'a,"b"@x.com' })).toMatch(/^"a,""b""@x\.com",/);
  });
});
