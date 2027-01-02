export interface AdminUserRow {
  address: string;
  username: string | null;
  email: string | null;
  phone: string | null;
  recoveryEmail: string | null;
  method: string;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
}

const COLUMNS: [string, keyof AdminUserRow][] = [
  ['Email', 'email'],
  ['Phone', 'phone'],
  ['Recovery email', 'recoveryEmail'],
  ['Sign-in method', 'method'],
  ['Signed up', 'firstLoginAt'],
  ['Last login', 'lastLoginAt'],
  ['Logins', 'loginCount'],
  ['Username', 'username'],
  ['Account ID', 'address'],
];

/**
 * Users pick their own email, and a spreadsheet runs a cell that starts with
 * one of these as a formula. A leading quote makes it plain text. Phone
 * numbers start with `+` too, but digits alone can't do anything.
 */
function cell(value: string | number | null): string {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text) && !/^\+\d+$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function usersToCsv(users: AdminUserRow[]): string {
  return [
    COLUMNS.map(([label]) => label).join(','),
    ...users.map((user) => COLUMNS.map(([, key]) => cell(user[key])).join(',')),
  ].join('\r\n');
}
