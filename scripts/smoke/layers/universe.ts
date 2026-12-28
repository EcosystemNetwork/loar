/**
 * Layer 3 — universe
 * Checks: list all universes (public), get profile, create a smoke-test
 * universe, read it back, publish it.
 * Identifies: Firestore read/write failures, universe router bugs.
 */
import type { SmokeConfig } from '../config.ts';
import { tRPCQuery, tRPCMutate } from '../client.ts';
import { sampleUniverseMeta } from '../fixtures.ts';
import { check, type CheckResult } from '../reporter.ts';

export interface UniverseResult {
  universeId: string | undefined;
  checks: CheckResult[];
}

export async function runUniverseLayer(
  cfg: SmokeConfig,
  token: string,
  address: string
): Promise<UniverseResult> {
  const results: CheckResult[] = [];
  let universeId: string | undefined;

  // 1. profiles.me — verifies the JWT is accepted and Firestore is readable
  results.push(
    await check('profiles.me → profile returned', async () => {
      if (!token) throw new Error('no JWT — auth layer failed');
      const profile = await tRPCQuery<{ address: string } | null>(cfg, 'profiles.me', null, token);
      // Profile may be null if not yet created — that's OK, just confirm the call succeeded
      const addr =
        (profile as Record<string, unknown> | null)?.address ??
        (profile as Record<string, unknown> | null)?.walletAddress ??
        address;
      return `account=${String(addr).slice(0, 10)}…`;
    })
  );

  // 2. universes.getAll — public, no JWT required
  results.push(
    await check('universes.getAll → list returned', async () => {
      const universes = await tRPCQuery<unknown[]>(cfg, 'universes.getAll');
      const count = Array.isArray(universes) ? universes.length : 0;
      return `${count} universe(s) in Firestore`;
    })
  );

  // 3. universes.getByCreator — public, filtered by smoke account
  results.push(
    await check('universes.getByCreator → query by account', async () => {
      if (!address) throw new Error('no account — auth layer failed');
      const universes = await tRPCQuery<unknown[]>(cfg, 'universes.getByCreator', {
        creator: address,
      });
      const count = Array.isArray(universes) ? universes.length : 0;
      return `${count} universe(s) by smoke account`;
    })
  );

  // 4. universes.createForFun — private unless asked otherwise
  results.push(
    await check('universes.createForFun → created, private by default', async () => {
      if (!token) throw new Error('no JWT — auth layer failed');
      const result = await tRPCMutate<{ id?: string; data?: { id?: string } }>(
        cfg,
        'universes.createForFun',
        sampleUniverseMeta(),
        token
      );
      const id = result?.id ?? result?.data?.id;
      if (!id) throw new Error(`no id in response: ${JSON.stringify(result).slice(0, 120)}`);
      const u = await tRPCQuery<{ data?: { isPrivate?: boolean } }>(
        cfg,
        'universes.get',
        { id },
        token
      );
      if (u?.data?.isPrivate !== true) throw new Error('expected isPrivate=true');
      universeId = id;
      return `id=${id.slice(0, 12)}…`;
    })
  );

  if (universeId) {
    // 5. A private universe must be invisible to everyone else
    results.push(
      await check('universes.get (signed out) → private universe hidden', async () => {
        const leaked = await tRPCQuery(cfg, 'universes.get', { id: universeId }).then(
          () => true,
          (err) => {
            if (/not found/i.test(String(err))) return false;
            throw err;
          }
        );
        if (leaked) throw new Error('private universe was served to a signed-out caller');
        return 'hidden ✓';
      })
    );

    // 6. The owner can publish it
    results.push(
      await check('universes.setPrivate(false) → public', async () => {
        await tRPCMutate(cfg, 'universes.setPrivate', { universeId, isPrivate: false }, token);
        const u = await tRPCQuery<{ data?: { isPrivate?: boolean } }>(cfg, 'universes.get', {
          id: universeId,
        });
        if (u?.data?.isPrivate) throw new Error('setPrivate(false) did not take effect');
        return 'now public ✓';
      })
    );
  }

  // 7. episodes.publishAsCanon — router registration probe (no real episode
  //    exists, NOT_FOUND is the expected response).
  if (token) {
    results.push(
      await check('episodes.publishAsCanon → registered', async () => {
        try {
          await tRPCMutate(
            cfg,
            'episodes.publishAsCanon',
            { episodeId: 'smoke-nonexistent-episode' },
            token
          );
          throw new Error('expected NOT_FOUND for nonexistent episode');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/No procedure found on path/.test(msg)) {
            throw new Error('ROUTER NOT REGISTERED: episodes.publishAsCanon');
          }
          if (/NOT_FOUND/i.test(msg) || /not found/i.test(msg)) {
            return 'expected:NOT_FOUND ✓';
          }
          throw err;
        }
      })
    );
  }

  // 8. episodes.list — public call must return only canon episodes. We can't
  //     assert on a specific count without seeded data, but we can verify the
  //     call succeeds and every returned episode has isCanon=true (drafts must
  //     be filtered out for anonymous viewers).
  if (universeId) {
    results.push(
      await check('episodes.list (public) → canon-only filter', async () => {
        const episodes = await tRPCQuery<
          Array<{ isCanon?: boolean }> | { data?: Array<{ isCanon?: boolean }> }
        >(cfg, 'episodes.list', { universeId, limit: 20 });
        const arr = Array.isArray(episodes)
          ? episodes
          : ((episodes as { data?: Array<{ isCanon?: boolean }> }).data ?? []);
        const nonCanon = arr.filter((e) => e.isCanon === false);
        if (nonCanon.length > 0) {
          throw new Error(`public list returned ${nonCanon.length} draft(s)`);
        }
        return `${arr.length} canon episode(s)`;
      })
    );
  }

  return { universeId, checks: results };
}
