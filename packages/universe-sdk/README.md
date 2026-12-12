# @loar/universe-sdk

TypeScript client for the LOAR Universe API. Use it from build tools, asset pipelines, and game backends to pull a universe's canon and game-ready assets, accept its usage terms, buy licenses, submit work for review, and receive webhooks.

No dependencies. Works on Node 18+, Deno, Bun, and edge runtimes.

The full guide is [docs/universe-api.md](../../docs/universe-api.md). The OpenAPI 3.1 document is served at `https://api.loar.fun/v1/openapi.json`. Use it to generate clients for other languages.

## Try it in the sandbox

`loar.universe('sandbox')` is a built-in demo universe that works with any key. It has real rigged glTF models, submissions reviewed instantly, and simulated licenses that never take money. Webhooks are delivered for real. See [Sandbox](../../docs/universe-api.md#sandbox).

## Pull a universe

```ts
import { LoarClient } from '@loar/universe-sdk';

// Keep the key in your build pipeline's secrets, never in a player build.
const loar = new LoarClient({ apiKey: process.env.LOAR_API_KEY! });
const brassport = loar.universe('0xabc…');

const { level, license } = await brassport.access();
console.log(level, license.summary);

// Assets are withheld until you accept the terms. Accepting binds your wallet,
// so only do it for terms you have read and agreed to.
if (license.acceptRequired && !license.accepted && license.termsId) {
  await brassport.acceptTerms(license.termsId);
}

let etag: string | undefined;
const res = await brassport.manifest({ kinds: ['person', 'thing'], etag });
if (!res.notModified) {
  etag = res.etag ?? undefined;
  for (const e of res.manifest.entities) {
    console.log(e.name, e.assets?.model?.glbUrl);
  }
}
```

`manifest({ etag })` returns `{ notModified: true }` until canon changes, so polling costs almost nothing.

## Submit work

```ts
import { readFile } from 'node:fs/promises';

// Up to 100MB. Uploads, then submits the URL for the owner to review.
const submission = await brassport.submitFile(
  await readFile('ari-lowpoly.glb'),
  'ari-lowpoly.glb',
  {
    kind: 'model',
    entityId: 'ent_ari',
    title: 'Ari, low-poly game body',
    rights: 'original',
    credit: 'Mina K.',
  }
);

const pending = await brassport.submissions.list({ status: 'pending' });
```

## Licenses and royalties

```ts
const offers = await brassport.offers();
// Pay offer.priceWei to offer.payoutAddress from your wallet first.
const license = await brassport.licenses.buy({ offerId: offers[0].id, txHash: '0x…' });

await brassport.royalties.report({
  periodStart: '2026-10-01T00:00:00Z',
  periodEnd: '2026-11-01T00:00:00Z',
  grossRevenue: '12000.00',
  currency: 'USD',
  amountWei: '200000000000000000',
  txHash: '0x…',
});
```

## Webhooks

```ts
const hook = await brassport.webhooks.create({
  url: 'https://studio.example/loar-hook',
  events: ['submission.reviewed', 'grant.updated'],
});
// hook.secret is shown once. Store it.
```

Verify deliveries with the raw body:

```ts
import { parseWebhook } from '@loar/universe-sdk';

app.post('/loar-hook', async (req, res) => {
  const raw = req.rawBody.toString('utf8'); // the exact bytes received
  try {
    const event = await parseWebhook(raw, req.headers, process.env.LOAR_WEBHOOK_SECRET!);
    if (event.type === 'submission.reviewed') {
      // event.data is the submission
    }
    res.sendStatus(204);
  } catch {
    res.sendStatus(401);
  }
});
```

## Errors

Every failed call throws `LoarApiError` with `status`, `code` (e.g. `FORBIDDEN`, `CONFLICT`), `message`, and `issues` for validation failures. Reads are retried on 429 and 5xx (`maxRetries`, default 2). Writes are never retried, so a payment is never recorded twice.

## Types

Every request and response type is exported: `Manifest`, `ManifestEntity`, `Submission`, `Offer`, `License`, `Webhook`, `SubmitInput`, and the others. They are generated from the server's schemas (`src/types.gen.ts`). Do not edit that file. Regenerate it with:

```bash
pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts
```

The server's tests fail when it is out of date.
