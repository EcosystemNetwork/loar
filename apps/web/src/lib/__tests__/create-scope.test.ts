import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createHubSearch,
  createKindSearch,
  createPageRedirect,
  shouldBounceToLogin,
} from '../create-scope';

const UNIVERSE = '0x1e553b63837425d19c0a1f553abc4ea1623dfd05';

describe('shouldBounceToLogin', () => {
  it('does not bounce a signed-in user before the session check resolves', () => {
    expect(
      shouldBounceToLogin({
        sessionReady: false,
        isAuthenticated: false,
        isAuthenticating: false,
      })
    ).toBe(false);
  });

  it('does not bounce while a sign-in is in progress', () => {
    expect(
      shouldBounceToLogin({
        sessionReady: true,
        isAuthenticated: false,
        isAuthenticating: true,
      })
    ).toBe(false);
  });

  it('does not bounce once the session is confirmed', () => {
    expect(
      shouldBounceToLogin({
        sessionReady: true,
        isAuthenticated: true,
        isAuthenticating: false,
      })
    ).toBe(false);
  });

  it('bounces only after auth resolves to signed-out', () => {
    expect(
      shouldBounceToLogin({
        sessionReady: true,
        isAuthenticated: false,
        isAuthenticating: false,
      })
    ).toBe(true);
  });
});

describe('createPageRedirect', () => {
  it('keeps ?universe= on the login return path for a kind form', () => {
    expect(createPageRedirect('/create/faction', UNIVERSE)).toBe(
      `/create/faction?universe=${UNIVERSE}`
    );
  });

  it('keeps ?universe= on the create hub return path', () => {
    expect(createPageRedirect('/create', UNIVERSE)).toBe(`/create?universe=${UNIVERSE}`);
  });

  it('leaves the path alone when no universe was requested', () => {
    expect(createPageRedirect('/create/faction', undefined)).toBe('/create/faction');
    expect(createPageRedirect('/create/faction', null)).toBe('/create/faction');
    expect(createPageRedirect('/create/faction', '')).toBe('/create/faction');
  });
});

describe('createKindSearch', () => {
  it('carries a universe from the create hub into /create/$kind', () => {
    expect(createKindSearch(UNIVERSE)).toEqual({ universe: UNIVERSE });
  });

  it('does not treat gallery or off targets as a universe', () => {
    expect(createKindSearch('__gallery__')).toEqual({});
    expect(createKindSearch('__off__')).toEqual({});
    expect(createKindSearch(undefined)).toEqual({});
    expect(createKindSearch(null)).toEqual({});
    expect(createKindSearch('')).toEqual({});
  });
});

describe('createHubSearch', () => {
  it('forwards universe and the other create-hub params', () => {
    expect(
      createHubSearch({
        universe: UNIVERSE,
        mode: 'video',
        image: 'https://cdn.example/shot.png',
        prompt: 'a faction hall',
        ignored: 'nope',
      })
    ).toEqual({
      universe: UNIVERSE,
      mode: 'video',
      image: 'https://cdn.example/shot.png',
      prompt: 'a faction hall',
    });
  });

  it('drops a non-url image so the create route schema does not reject the redirect', () => {
    expect(createHubSearch({ universe: UNIVERSE, image: 'not a url', mode: 'nope' })).toEqual({
      universe: UNIVERSE,
    });
  });
});

describe('create routes use the scope helpers', () => {
  it('kind-form login redirects go through createPageRedirect instead of a bare path', () => {
    const src = readFileSync(resolve(__dirname, '../../routes/create/$kind.tsx'), 'utf8');
    expect(src).toContain('createPageRedirect(');
    expect(src).toContain('shouldBounceToLogin(');
    expect(src).toContain('await awaitSessionValidation()');
    expect(src).not.toMatch(/redirect:\s*`\/create\/\$\{/);
  });

  it('the create hub link into a kind form uses createKindSearch', () => {
    const src = readFileSync(
      resolve(__dirname, '../../components/sandbox/GenerateConsole.tsx'),
      'utf8'
    );
    expect(src).toContain('createKindSearch(');
  });

  it('the /sandbox hop onto /create forwards search', () => {
    const src = readFileSync(resolve(__dirname, '../../routes/sandbox.tsx'), 'utf8');
    expect(src).toContain('createHubSearch(');
  });
});
