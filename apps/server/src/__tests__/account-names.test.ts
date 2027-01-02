/** Everyone has a username, and an account ID is never used as a name. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, db } = vi.hoisted(() => {
  const store: Record<string, any> = {};
  const snap = (id: string) => ({ id, exists: !!store[id], data: () => store[id] });
  const ref = (id: string) => ({ id, get: async () => snap(id) });
  const query = (value?: string) => ({
    where: (_k: string, _op: string, v: string) => query(v),
    limit: () => query(value),
    get: async () => {
      const docs = Object.keys(store)
        .filter((id) => store[id].username === value)
        .map(snap);
      return { empty: docs.length === 0, docs };
    },
  });
  const db = {
    collection: () => ({ ...query(), doc: ref }),
    getAll: async (...refs: any[]) => refs.map((r) => snap(r.id)),
    runTransaction: async (fn: any) =>
      fn({
        get: (target: any) => target.get(),
        set: (r: any, data: any) => (store[r.id] = { ...store[r.id], ...data }),
      }),
  };
  return { store, db };
});
vi.mock('../lib/firebase', () => ({ db, firebaseAvailable: true }));

import { appRouter } from '../routers/index';
import {
  UNNAMED,
  accountName,
  ensureUsername,
  getAccountNames,
  isUsernameAllowed,
  randomUsername,
} from '../services/account-names';

const A = '0x' + 'ab'.repeat(20);
const caller = (uid?: string) =>
  appRouter.createCaller({
    user: uid ? { uid, address: uid } : null,
    clientIp: '127.0.0.1',
  } as never);

beforeEach(() => Object.keys(store).forEach((k) => delete store[k]));

describe('accountName', () => {
  it('prefers the display name, then the username', () => {
    expect(accountName({ displayName: 'Ann', username: 'ann' }).name).toBe('Ann');
    expect(accountName({ username: 'ann' }).name).toBe('ann');
    expect(accountName(undefined).name).toBe(UNNAMED);
  });

  it('ignores a display name that is a shortened account ID', () => {
    expect(accountName({ displayName: '0xabab...abab', username: 'ann' }).name).toBe('ann');
    expect(accountName({ displayName: '0xabab…abab' }).name).toBe(UNNAMED);
  });
});

describe('ensureUsername', () => {
  it('gives a new account a private profile with a valid username', async () => {
    const username = await ensureUsername(A.toUpperCase().replace('0X', '0x'));
    expect(username).toMatch(/^[a-z]+-[a-z]+-\d{5}$/);
    expect(username.length).toBeLessThanOrEqual(30);
    expect(store[A]).toMatchObject({ uid: A, username, visibility: 'private' });
    expect(await ensureUsername(A)).toBe(username);
  });

  it('keeps what is already on a profile', async () => {
    store[A] = { contentCount: 3, visibility: 'public' };
    await ensureUsername(A);
    expect(store[A]).toMatchObject({ contentCount: 3, visibility: 'public' });
  });

  it('never changes a chosen username', async () => {
    store[A] = { username: 'ann' };
    expect(await ensureUsername(A)).toBe('ann');
  });
});

it('looks names up whatever the case of the ID', async () => {
  store[A] = { username: 'ann' };
  const mixed = '0x' + 'aB'.repeat(20);
  const names = await getAccountNames([mixed, 'gone', 'a/b']);
  expect(names.get(mixed)!.username).toBe('ann');
  expect(names.get('gone')!.name).toBe(UNNAMED);
  expect(names.get('a/b')!.name).toBe(UNNAMED);
});

describe('choosing a username', () => {
  it('refuses account IDs, pages and staff names', async () => {
    expect(['0xabab', A, 'edit', 'Admin'].some(isUsernameAllowed)).toBe(false);
    expect(isUsernameAllowed(randomUsername())).toBe(true);
    await expect(caller(A).profiles.upsert({ username: 'edit' })).rejects.toThrow('not available');
  });

  it('can be done without a display name', async () => {
    await caller(A).profiles.upsert({ username: 'Ann' });
    expect(await caller().profiles.nameOf({ uid: A })).toMatchObject({
      username: 'ann',
      name: 'ann',
    });
  });

  it('refuses one that is taken', async () => {
    store.other = { username: 'ann' };
    await expect(caller(A).profiles.upsert({ username: 'ann' })).rejects.toThrow('taken');
  });
});

it('opens a profile from an old account ID link, and hides private details', async () => {
  store[A] = { username: 'ann', bio: 'secret', visibility: 'private' };
  const profile = await caller().profiles.getByUsername({ username: A });
  expect(profile).toMatchObject({ username: 'ann', displayName: 'ann' });
  expect(profile).not.toHaveProperty('bio');
});
