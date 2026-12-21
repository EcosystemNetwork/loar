import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { clipPath, forgetClip, outputDirFrom } from './gpu-cleanup.js';

it('finds the output folder only when ComfyUI says exactly where it is', () => {
  expect(outputDirFrom(['/opt/ComfyUI/main.py', '--port', '1'])).toBe('/opt/ComfyUI/output');
  expect(outputDirFrom(['main.py', '--output-directory', '/data/out'])).toBe('/data/out');
  expect(outputDirFrom(['main.py', '--output-directory=/data/out'])).toBe('/data/out');
  expect(outputDirFrom(['/a/main.py', '--base-directory', '/b'])).toBe('/b/output');
  expect(outputDirFrom(['main.py'])).toBeNull();
  expect(outputDirFrom(['/a/main.py', '--output-directory', 'relative'])).toBeNull();
  expect(outputDirFrom([])).toBeNull();
});

it('only accepts an mp4 inside output/loar', () => {
  const ok = (subfolder: string, filename: string) => clipPath('/out', { subfolder, filename });
  expect(ok('loar', 'a.mp4')).toBe('/out/loar/a.mp4');
  expect(ok('', 'a.mp4')).toBeNull();
  expect(ok('loar', '../a.mp4')).toBeNull();
  expect(ok('loar-private', 'a.mp4')).toBeNull();
  expect(ok('loar/../../home', 'a.mp4')).toBeNull();
  expect(ok('loar', '/etc/a.mp4')).toBeNull();
  expect(ok('loar', 'notes.txt')).toBeNull();
});

it('removes one clip and its prompt, and leaves the rest', async () => {
  const out = mkdtempSync(join(tmpdir(), 'loar-cleanup-'));
  mkdirSync(join(out, 'loar'));
  for (const f of ['shared.mp4', 'mine.mp4']) writeFileSync(join(out, 'loar', f), 'x');
  const posts: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST') posts.push(`${req.url} ${body}`);
    res.end(JSON.stringify({ system: { argv: ['main.py', '--output-directory', out] } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const clip = { promptId: 'p1', file: { subfolder: 'loar', filename: 'shared.mp4' } };
  expect(await forgetClip(url, clip)).toBe(true);
  expect(existsSync(join(out, 'loar', 'shared.mp4'))).toBe(false);
  expect(existsSync(join(out, 'loar', 'mine.mp4'))).toBe(true);
  expect(posts).toEqual(['/history {"delete":["p1"]}']);
  expect(await forgetClip(url, clip)).toBe(false); // already gone
  server.close();
});
