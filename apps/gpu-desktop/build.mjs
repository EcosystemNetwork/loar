import { build } from 'esbuild';
import { cpSync, readdirSync, rmSync } from 'node:fs';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
};
if (process.argv.includes('--test')) {
  rmSync('dist-test', { recursive: true, force: true });
  await build({
    ...common,
    entryPoints: readdirSync('test')
      .filter((f) => f.endsWith('.test.ts'))
      .map((f) => `test/${f}`),
    outdir: 'dist-test',
    outExtension: { '.js': '.cjs' },
  });
} else {
  rmSync('dist', { recursive: true, force: true });
  await build({
    ...common,
    entryPoints: ['src/main.ts', 'src/preload.ts', 'src/headless.ts'],
    outdir: 'dist',
    outExtension: { '.js': '.cjs' },
  });
  cpSync('ui', 'dist/ui', { recursive: true });
}
