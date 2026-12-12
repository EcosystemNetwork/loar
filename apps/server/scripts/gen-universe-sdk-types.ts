/**
 * Write packages/universe-sdk/src/types.gen.ts from the Universe API's
 * OpenAPI document. Run after changing a universeApi procedure or a response
 * schema in src/routes/universe-api.openapi.ts.
 *
 *   pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts
 */
import { writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { renderSdkTypes } from '../src/routes/universe-api.sdk-gen';

const target = fileURLToPath(
  new URL('../../../packages/universe-sdk/src/types.gen.ts', import.meta.url)
);
writeFileSync(target, renderSdkTypes());
console.log(`wrote ${target}`);
