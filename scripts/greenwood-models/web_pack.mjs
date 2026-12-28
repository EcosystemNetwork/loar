#!/usr/bin/env node
/**
 * Portable GLB -> web GLB for rigged and animated models: Meshopt geometry + KTX2 textures.
 *
 *   node web_pack.mjs in.glb out.glb [in2.glb out2.glb ...]
 *
 * Meshopt also compresses animation, which Draco does not. KTX2 textures stay compressed in graphics memory, but the
 * download is larger than Draco + WebP. All maps use ETC1S: on a 2K Greenwood body UASTC was 4-6 times larger, for
 * detail nobody sees (ETC1S measured 39-43 dB PSNR against the source). Needs `ktx` 4.4+ (Khronos KTX-Software) on PATH.
 * three.js: loader.setMeshoptDecoder(MeshoptDecoder); loader.setKTX2Loader(ktx2Loader.detectSupport(renderer)).
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS, KHRTextureBasisu } = require('@gltf-transform/extensions');
const { dedup, listTextureSlots, meshopt, prune, resample } = require('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder } = require('meshoptimizer');
const sharp = require('sharp');

const args = process.argv.slice(2);
if (!args.length || args.length % 2) throw new Error('usage: web_pack.mjs in.glb out.glb [...]');
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

for (let i = 0; i < args.length; i += 2) {
  const [src, dst] = [args[i], args[i + 1]];
  const doc = await io.read(src);
  const tmp = mkdtempSync(path.join(path.dirname(path.resolve(dst)), '.webpack-'));
  try {
    await doc.transform(
      dedup(),
      prune({ keepLeaves: true }),
      resample(),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );
    for (const [n, tex] of doc.getRoot().listTextures().entries()) {
      if (tex.getMimeType() === 'image/ktx2') continue;
      const slots = listTextureSlots(tex);
      const colour = slots.some((s) => /baseColor|emissive/i.test(s));
      const normal = slots.some((s) => /normal/i.test(s));
      const png = path.join(tmp, `${n}.png`),
        ktx = path.join(tmp, `${n}.ktx2`);
      const img = sharp(tex.getImage());
      const { width, height, hasAlpha } = await img.metadata();
      // KTX2 in glTF needs sides that are a multiple of 4.
      const w = Math.max(4, Math.round(width / 4) * 4),
        h = Math.max(4, Math.round(height / 4) * 4);
      const alpha = hasAlpha && colour;
      let out = img.resize(w, h, { fit: 'fill' });
      out = alpha ? out.ensureAlpha() : out.removeAlpha();
      await out.toColourspace('srgb').png().toFile(png);
      const chans = alpha ? 'R8G8B8A8' : 'R8G8B8';
      execFileSync(
        'ktx',
        [
          'create',
          '--format',
          `${chans}_${colour ? 'SRGB' : 'UNORM'}`,
          '--assign-tf',
          colour ? 'srgb' : 'linear',
          '--generate-mipmap',
          '--encode',
          'basis-lz',
          '--clevel',
          '2',
          '--qlevel',
          normal ? '200' : '128',
          png,
          ktx,
        ],
        { stdio: 'pipe' }
      );
      tex.setImage(new Uint8Array(readFileSync(ktx))).setMimeType('image/ktx2');
      if (tex.getURI()) tex.setURI(tex.getURI().replace(/\.\w+$/, '.ktx2'));
    }
    if (doc.getRoot().listTextures().length)
      doc.createExtension(KHRTextureBasisu).setRequired(true);
    writeFileSync(`${dst}.part`, await io.writeBinary(doc));
    renameSync(`${dst}.part`, dst);
    console.log(`WEBPACK OK ${path.basename(dst)} ${statSync(src).size} -> ${statSync(dst).size}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
