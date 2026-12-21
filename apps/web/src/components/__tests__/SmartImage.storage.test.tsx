import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

const URL_ = `https://firebasestorage.googleapis.com/v0/b/b.firebasestorage.app/o/objects%2Fab%2F${'ab'.repeat(32)}?alt=media&token=t`;

describe('SmartImage resizeStorage', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_SERVER_URL', 'https://api.test');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it('leaves Firebase images alone unless asked', async () => {
    const { SmartImage } = await import('../SmartImage');
    const { container } = render(<SmartImage src={URL_} alt="x" />);
    expect(container.querySelector('img')!.getAttribute('srcset')).toBeNull();
  });

  it('uses the proxy when asked, and falls back to the original if it fails', async () => {
    const { SmartImage } = await import('../SmartImage');
    const { container } = render(<SmartImage src={URL_} alt="x" resizeStorage sizes="56px" />);
    const img = () => container.querySelector('img');
    expect(img()!.getAttribute('srcset')).toContain('https://api.test/api/img?url=');
    fireEvent.error(img()!);
    expect(img()!.getAttribute('srcset')).toBeNull();
    expect(img()!.getAttribute('src')).toBe(URL_);
    fireEvent.error(img()!);
    expect(img()).toBeNull();
  });
});
