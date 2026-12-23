/**
 * PR #79 follow-up: Firebase and Synapse URL uploads recorded CSAM holds
 * under synthetic ids ('firebase-upload-from-url' / 'synapse-upload-from-url').
 * The authenticated caller's uid must reach the hold record instead.
 */
import { describe, expect, it, vi } from 'vitest';
import { firebaseStorageService } from '../services/firebase-storage';
import { getSynapseService } from '../services/synapse';
import { createAuthCaller } from './helpers';

describe('URL upload CSAM attribution', () => {
  it('firebaseStorage.uploadFromUrl passes ctx.user.uid to the service', async () => {
    await createAuthCaller({ uid: 'real-user' }).firebaseStorage.uploadFromUrl({
      url: 'https://storage.googleapis.com/b/x.png',
    });
    expect(vi.mocked(firebaseStorageService.uploadFromUrl)).toHaveBeenLastCalledWith(
      'https://storage.googleapis.com/b/x.png',
      undefined,
      'real-user'
    );
  });

  it('synapse.uploadFromUrl passes ctx.user.uid to the service', async () => {
    await createAuthCaller({ uid: 'real-user' }).synapse.uploadFromUrl({
      url: 'https://storage.googleapis.com/b/x.png',
    });
    const service = await vi.mocked(getSynapseService).mock.results.at(-1)!.value;
    expect(service.uploadFromUrl).toHaveBeenLastCalledWith(
      'https://storage.googleapis.com/b/x.png',
      'real-user'
    );
  });
});

describe('services record the given uploader on the CSAM gate', () => {
  it('firebase-storage and synapse no longer hardcode a synthetic uploader id', async () => {
    const { readFile } = await import('node:fs/promises');
    for (const f of ['../services/firebase-storage.ts', '../services/synapse.ts']) {
      const src = await readFile(new URL(f, import.meta.url), 'utf8');
      expect(src).not.toMatch(/uploaderUid:\s*'(firebase|synapse)-upload-from-url'/);
    }
  });
});
