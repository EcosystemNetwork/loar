import { sentryVitePlugin } from '@sentry/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig, type Plugin, type Rollup } from 'vite';
import { visualizer } from 'rollup-plugin-visualizer';

/**
 * Vite plugin that fails the build if browser code imports Node.js builtins
 * or server-only packages (ponder, @ponder/*).
 */
function browserBoundaryGuard(): Plugin {
  const BANNED = /^(node:|ponder|@ponder\/|firebase-admin|hono)/;
  const CROSS_APP = /\/apps\/(server|indexer)\//;
  return {
    name: 'browser-boundary-guard',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer && !importer.includes('node_modules')) {
        if (BANNED.test(source)) {
          throw new Error(
            `[browser-boundary-guard] Browser code cannot import "${source}".\n` +
              `  Imported from: ${importer}\n` +
              `  Move this import to a server-only module or use a browser-safe alternative.`
          );
        }
        if (CROSS_APP.test(source)) {
          throw new Error(
            `[browser-boundary-guard] Browser code cannot import from apps/server or apps/indexer.\n` +
              `  Import: "${source}"\n` +
              `  Imported from: ${importer}\n` +
              `  Use @loar/shared for shared types instead.`
          );
        }
      }
      return null;
    },
  };
}

/**
 * Rollup plugin that fails the build on circular imports between our source
 * files. Circular deps are the root cause of TDZ crashes in production
 * bundles. Escape hatch: set LOAR_ALLOW_CIRCULAR=1.
 */
function failOnCircularImports(): Plugin {
  return {
    name: 'fail-on-circular-imports',
    buildEnd() {
      if (process.env.LOAR_ALLOW_CIRCULAR === '1') return;

      const moduleIds = (this as unknown as Rollup.PluginContext).getModuleIds?.();
      if (!moduleIds) return;

      const cycles: string[][] = [];
      const visited = new Set<string>();

      for (const id of moduleIds) {
        if (id.includes('node_modules') || visited.has(id)) continue;

        const stack: string[] = [];
        const inStack = new Set<string>();

        const dfs = (moduleId: string) => {
          if (moduleId.includes('node_modules')) return;
          if (inStack.has(moduleId)) {
            const cycleStart = stack.indexOf(moduleId);
            cycles.push(stack.slice(cycleStart));
            return;
          }
          if (visited.has(moduleId)) return;

          stack.push(moduleId);
          inStack.add(moduleId);

          const mod = (this as unknown as Rollup.PluginContext).getModuleInfo(moduleId);
          if (mod) {
            for (const dep of mod.importedIds) {
              dfs(dep);
            }
          }

          inStack.delete(moduleId);
          stack.pop();
          visited.add(moduleId);
        };

        dfs(id);
      }

      if (cycles.length > 0) {
        const root = process.cwd();
        const summary = cycles
          .slice(0, 5)
          .map((c, i) => `  ${i + 1}. ${c.map((p) => p.replace(root, '.')).join(' → ')}`)
          .join('\n');
        this.error(
          `[fail-on-circular-imports] Found ${cycles.length} circular import(s):\n${summary}\n` +
            `  Fix the cycles or set LOAR_ALLOW_CIRCULAR=1 to bypass.`
        );
      }
    },
  };
}

// Netlify sets COMMIT_REF on every build. Tags Sentry events with the deploy.
if (!process.env.VITE_RELEASE && process.env.COMMIT_REF) {
  process.env.VITE_RELEASE = process.env.COMMIT_REF;
}
const release = process.env.VITE_RELEASE;
const uploadSourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN);

export default defineConfig({
  base: '/',
  envDir: path.resolve(__dirname, '../../'),
  plugins: [
    browserBoundaryGuard(),
    failOnCircularImports(),
    tailwindcss(),
    // TanStack Router plugin MUST come before the JSX transform (react()).
    // autoCodeSplitting splits each file-based route into its own chunk. Without
    // this every route's component + imports land in the main entry bundle,
    // which pushes the index chunk past 1.5MB gzipped. With it, marketing pages
    // (landing, pricing) don't pay for wallet/wagmi code until the user
    // navigates to a route that actually needs it.
    tanstackRouter({ autoCodeSplitting: true }),
    react(),
    // Bundle analyzer — only when BUNDLE_ANALYZE=1 so normal builds stay fast.
    // Produces apps/web/dist/stats.html with a treemap of chunk sizes, gzip,
    // and brotli. Open after build to see where the weight lives.
    process.env.BUNDLE_ANALYZE === '1'
      ? visualizer({
          filename: 'dist/stats.html',
          template: 'treemap',
          gzipSize: true,
          brotliSize: true,
          open: false,
        })
      : null,
    // Source map upload — only when SENTRY_AUTH_TOKEN is set. Must stay last.
    uploadSourceMaps
      ? sentryVitePlugin({
          org: process.env.SENTRY_ORG || 'loar-yj',
          project: process.env.SENTRY_PROJECT || 'loar-web',
          release: release ? { name: release } : undefined,
          sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
          telemetry: false,
          // A Sentry outage must not block a deploy.
          errorHandler: (err) => console.warn('[sentry] source map upload failed:', err.message),
        })
      : null,
  ].filter(Boolean) as Plugin[],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@loar/abis/addresses': path.resolve(__dirname, '../../packages/abis/src/addresses.ts'),
      '@loar/abis/generated': path.resolve(__dirname, '../../packages/abis/src/generated.ts'),
      '@loar/shared/trpc': path.resolve(__dirname, '../../packages/shared/src/trpc.ts'),
    },
    dedupe: ['wagmi', 'viem', '@tanstack/react-query', 'react', 'react-dom'],
  },
  build: {
    // 'hidden': no sourceMappingURL comment; the maps are deleted after upload.
    sourcemap: uploadSourceMaps ? 'hidden' : false,
    // Initial load is ~258KB gzip (entry ~210KB + react-vendor ~48KB) after splitting
    // MetaMask/WalletConnect and Sentry/hls.js/three.js off the boot path.
    // Further splitting (radix, wagmi) risks dual-React-instance crashes and
    // is deferred to a post-testnet pass. Bumping the warn limit to 1700KB
    // to silence the noisy warning on chunks we've audited.
    chunkSizeWarningLimit: 1700,
    rollupOptions: {
      output: {
        // Split large non-React deps into their own chunks to reduce initial
        // bundle size. viem/@noble/abitype and @safe-global are deliberately NOT
        // listed: forcing them into manual chunks made the entry statically
        // depend on the whole 170KB viem chunk (signing crypto and all) even
        // though it only needs createConfig/getAddress/formatUnits, and a `safe`
        // chunk swallowed viem when `viem` was removed alone. Let Rollup split
        // them naturally — the entry keeps only the tree-shaken pieces it uses.
        // IMPORTANT: @radix-ui, wagmi, @tanstack/* and anything
        // that calls React hooks at load time must stay in the default chunk
        // with React to avoid dual-React-instance crashes (React error #310).
        manualChunks(id) {
          // React + its CJS interop shims get an explicit home. Without this,
          // Rollup parks `commonjsHelpers` and the react interop wrapper in
          // whichever manual chunk touches them first (it was `sentry`), so the
          // entry statically depended on the 130KB Sentry chunk just to boot
          // React and Sentry could never be loaded lazily. One chunk = still a
          // single React instance.
          if (
            id.includes('commonjsHelpers') ||
            /node_modules\/(react|react-dom|scheduler|use-sync-external-store)\//.test(id)
          ) {
            return 'react-vendor';
          }
          if (id.includes('node_modules')) {
            // Heavy crypto/wallet libs that don't import React directly.
            if (
              id.includes('@metamask') ||
              id.includes('@walletconnect') ||
              id.includes('/qrcode.react/')
            ) {
              return 'wallet-adapters';
            }
            // Waveform lib — pure non-React, used only by the voice studio.
            // (hls.js is dynamically imported by useHlsVideo, so it splits on
            // its own; lumping it in here made the voice studio pay for it.)
            if (id.includes('/wavesurfer.js/')) {
              return 'media';
            }
            // Sentry — initialized once at boot but shouldn't bloat the
            // landing-page render path.
            if (id.includes('@sentry/')) {
              return 'sentry';
            }
          }
        },
      },
    },
  },
  server: {
    port: 3001,
    hmr: {
      port: 3001,
    },
    headers: {
      'Permissions-Policy': 'local-network=(), loopback-network=()',
    },
  },
});
