import { describe, expect, it } from 'vitest';
import { GPU_APP_VERSION, gpuAppUpdate } from '../gpu-download';

describe('gpuAppUpdate', () => {
  it('asks old desktop apps to update and leaves current ones alone', () => {
    expect(gpuAppUpdate('desktop-0.1.1')).toBe('needed');
    expect(gpuAppUpdate(`desktop-${GPU_APP_VERSION}`)).toBeNull();
    expect(gpuAppUpdate('desktop-9.0.0')).toBeNull();
  });

  it('can only guess for apps before 0.1.2 and the CLI', () => {
    expect(gpuAppUpdate('0.1.0')).toBe('maybe');
    expect(gpuAppUpdate(null)).toBeNull();
  });
});
