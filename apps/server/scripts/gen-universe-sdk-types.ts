/**
 * Write the Universe SDKs' generated types from the Universe API's OpenAPI
 * document: packages/universe-sdk/src/types.gen.ts (TypeScript) and
 * packages/universe-sdk-python/loar_universe/types.py (Python), and
 * packages/universe-sdk-csharp/Loar.Universe/Types.g.cs (C#). Run after changing a universeApi procedure or a response
 * schema in src/routes/universe-api.openapi.ts.
 *
 *   pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts
 */
import { mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { renderSdkTypes } from '../src/routes/universe-api.sdk-gen';
import { renderPythonTypes } from '../src/routes/universe-api.sdk-gen-python';
import { renderCSharpTypes } from '../src/routes/universe-api.sdk-gen-csharp';

const target = fileURLToPath(
  new URL('../../../packages/universe-sdk/src/types.gen.ts', import.meta.url)
);
writeFileSync(target, renderSdkTypes());
console.log(`wrote ${target}`);

const pyTarget = fileURLToPath(
  new URL('../../../packages/universe-sdk-python/loar_universe/types.py', import.meta.url)
);
mkdirSync(dirname(pyTarget), { recursive: true });
writeFileSync(pyTarget, renderPythonTypes());
console.log(`wrote ${pyTarget}`);

const csTarget = fileURLToPath(
  new URL('../../../packages/universe-sdk-csharp/Loar.Universe/Types.g.cs', import.meta.url)
);
mkdirSync(dirname(csTarget), { recursive: true });
writeFileSync(csTarget, renderCSharpTypes());
console.log(`wrote ${csTarget}`);
