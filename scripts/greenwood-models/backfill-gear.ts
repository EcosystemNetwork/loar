/**
 * Greenwood Outlaws — backfill gear specs and skeletons, so the Universe API's
 * production status (docs/universe-api.md#production-status) has real data.
 *
 * - Every `thing` whose catalog slot is equippable gets metadata.gear: slot, fit
 *   (rigid or skinned), inventory grid size, icon, and default mount bones for
 *   rigid gear. Mounts are marked `calibrated: false`: they name the right bone
 *   but their offsets haven't been measured on a body yet.
 * - Every rigged person whose rig is a Tripo biped gets
 *   metadata.puppet.skeleton = "tripo-biped-41".
 *
 * Only fills what is empty. --replace overwrites existing gear blocks.
 *
 *   pnpm tsx scripts/greenwood-models/backfill-gear.ts                 # dry run, emulator
 *   pnpm tsx scripts/greenwood-models/backfill-gear.ts --live          # dry run, production
 *   pnpm tsx scripts/greenwood-models/backfill-gear.ts --live --commit
 */
import path from 'path';
import os from 'os';

const args = process.argv.slice(2);
const LIVE = args.includes('--live');
const COMMIT = args.includes('--commit');
const REPLACE = args.includes('--replace');
if (LIVE) {
  // Same switch as publish-to-wiki.ts: .env targets the emulator.
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH =
    process.env.LIVE_SERVICE_ACCOUNT_PATH ??
    path.join(os.homedir(), '.config/loar/loar-db-sa.json');
}

import { hashText } from '../../apps/server/src/lib/account-id';
import { initFirebaseAdmin } from '../lib/firebase-admin';

const UNIVERSE_ID = ('0x' + hashText('loar:offchain:greenwood-outlaws').slice(-40)).toLowerCase();
const SKELETON = 'tripo-biped-41';

type Fit = 'rigid' | 'skinned';
interface SlotDefault {
  fit: Fit;
  size: [number, number];
  stowed?: string;
  held?: string;
}

// Mount bones match scripts/greenwood-models/dress.py. Sizes follow action-RPG
// convention for a 10x4 grid.
const SLOTS: Record<string, SlotDefault> = {
  head: { fit: 'skinned', size: [2, 2] },
  torso: { fit: 'skinned', size: [2, 3] },
  arms: { fit: 'skinned', size: [2, 2] },
  hands: { fit: 'skinned', size: [2, 2] },
  legs: { fit: 'skinned', size: [2, 3] },
  feet: { fit: 'skinned', size: [2, 2] },
  back: { fit: 'skinned', size: [2, 3] },
  quiver: { fit: 'rigid', size: [1, 3], stowed: 'Pelvis' },
  main_hand: { fit: 'rigid', size: [1, 3], stowed: 'Pelvis', held: 'R_Hand' },
  off_hand: { fit: 'rigid', size: [2, 3], stowed: 'Spine02', held: 'L_Hand' },
  ranged: { fit: 'rigid', size: [2, 3], stowed: 'Spine02', held: 'L_Hand' },
};

/** Bows and crossbows are catalogued as main_hand but wear in `ranged`. */
function slotFor(catalogSlot: string, name: string): string | null {
  if (/\b(cross)?bow\b|longbow/i.test(name)) return 'ranged';
  return SLOTS[catalogSlot] ? catalogSlot : null;
}

/** Smaller footprints for small weapons. */
function sizeFor(slot: string, name: string): [number, number] {
  if (slot === 'main_hand' && /dagger|knife|dirk|cosh|sap/i.test(name)) return [1, 2];
  if (slot === 'main_hand' && /axe|mace|club|hammer|cudgel/i.test(name)) return [2, 3];
  return SLOTS[slot].size;
}

const mount = (bone: string) => ({
  bone,
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: 1,
  calibrated: false,
});

function gearFor(slot: string, name: string, iconUrl: string | null) {
  const d = SLOTS[slot];
  return {
    slot,
    fit: d.fit,
    size: sizeFor(slot, name),
    iconUrl,
    bodyTypes: ['any'],
    skeleton: SKELETON,
    ...(d.fit === 'rigid'
      ? {
          mounts: {
            stowed: d.stowed ? mount(d.stowed) : null,
            held: d.held ? mount(d.held) : null,
            byBodyType: {},
          },
        }
      : {}),
    fits: {},
  };
}

async function main() {
  const { db, projectId } = initFirebaseAdmin();
  console.log(
    `${LIVE ? 'PRODUCTION' : 'emulator'} (${projectId}) · universe ${UNIVERSE_ID} · ${COMMIT ? 'COMMIT' : 'dry run'}`
  );
  const snap = await db.collection('entities').where('universeAddress', '==', UNIVERSE_ID).get();
  let gear = 0;
  let skeletons = 0;
  let skipped = 0;
  const batch = db.batch();

  for (const doc of snap.docs) {
    const data = doc.data();
    const m = (data.metadata ?? {}) as Record<string, any>;

    if (data.kind === 'thing') {
      const catalogSlot = String(m.greenwood?.slot ?? '');
      const slot = slotFor(catalogSlot, String(data.name ?? ''));
      if (!slot) continue;
      if (m.gear && !REPLACE) {
        skipped++;
        continue;
      }
      const g = gearFor(slot, String(data.name ?? ''), data.imageUrl ?? null);
      console.log(
        `gear  ${data.name}: ${g.slot}${slot !== catalogSlot ? ` (catalog: ${catalogSlot})` : ''}, ${g.fit}, ${g.size.join('x')}` +
          (g.mounts
            ? `, stowed ${g.mounts.stowed?.bone ?? '-'} / held ${g.mounts.held?.bone ?? '-'}`
            : '')
      );
      batch.update(doc.ref, { 'metadata.gear': g });
      gear++;
    }

    if (data.kind === 'person') {
      const p = m.puppet ?? {};
      const tripoBiped =
        p.riggedModelUrl && p.rigType === 'biped' && (!p.rigSpec || p.rigSpec === 'tripo');
      if (!tripoBiped || p.skeleton) continue;
      batch.update(doc.ref, { 'metadata.puppet.skeleton': SKELETON });
      skeletons++;
    }
  }

  console.log(
    `\n${gear} gear blocks, ${skeletons} skeletons to set; ${skipped} items already have gear${REPLACE ? '' : ' (use --replace to overwrite)'}.`
  );
  if (!COMMIT) {
    console.log('Dry run: nothing written. Add --commit to write.');
    return;
  }
  if (gear + skeletons === 0) return;
  await batch.commit();
  console.log('Written.');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
