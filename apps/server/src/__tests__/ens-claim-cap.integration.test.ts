/**
 * Concurrent ENS subname claims against a real Firestore emulator (the
 * transaction is the point, so no fake DB). Uses its own project id. Skips
 * when nothing listens on 127.0.0.1:8080.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { PROJECT, HOST } = vi.hoisted(() => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  return { PROJECT: `loar-ens-claims-${process.pid}`, HOST: 'http://127.0.0.1:8080' };
});
vi.mock('../lib/firebase', async () => {
  const { initializeApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  return {
    db: getFirestore(initializeApp({ projectId: PROJECT }, PROJECT)),
    firebaseAvailable: true,
  };
});

import {
  listAgentSubnamesByOwner,
  MAX_AGENT_SUBNAMES_PER_OWNER,
  registerAgentSubname,
  resetAgentSubnameClaimWindowsForTests,
} from '../lib/ens-agent-registry';

const OWNER = '0xabcdef0000000000000000000000000000000001';
const OTHER = '0x1111111111111111111111111111111111111111';

const up = await fetch(HOST).then(
  (r) => r.ok,
  () => false
);
const wipe = () =>
  fetch(`${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
    method: 'DELETE',
  });
const claim = (label: string, ownerUid = OWNER) =>
  registerAgentSubname({ label, address: ownerUid, aiAgentId: `agent-${label}`, ownerUid });

describe.skipIf(!up)('concurrent agent subname claims', () => {
  beforeEach(async () => {
    await wipe();
    resetAgentSubnameClaimWindowsForTests();
  });
  afterAll(async () => {
    await wipe();
  });

  it('never lets one owner exceed the cap', async () => {
    for (let i = 0; i < MAX_AGENT_SUBNAMES_PER_OWNER - 1; i++) {
      resetAgentSubnameClaimWindowsForTests();
      await claim(`seed-${i}`);
    }
    resetAgentSubnameClaimWindowsForTests();

    const results = await Promise.allSettled(['a', 'b', 'c', 'd'].map((l) => claim(`race-${l}`)));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await listAgentSubnamesByOwner(OWNER)).toHaveLength(MAX_AGENT_SUBNAMES_PER_OWNER);
  }, 30_000);

  it('gives a contested label to exactly one owner', async () => {
    const results = await Promise.allSettled([claim('contested'), claim('contested', OTHER)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  }, 30_000);
});
