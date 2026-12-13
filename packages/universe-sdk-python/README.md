# loar-universe

Python client for the LOAR Universe API. Pull a universe's canon and game-ready assets into a build pipeline, Blender, or a game backend; accept its usage terms; buy licenses; submit work for review; and verify webhooks.

Standard library only. Python 3.9+, so it also runs inside Blender's bundled Python.

The full guide is [docs/universe-api.md](../../docs/universe-api.md). The OpenAPI 3.1 document is at `https://api.loar.fun/v1/openapi.json`.

## Try it in the sandbox

`"sandbox"` is a built-in demo universe that works with any key. It has real rigged glTF models, submissions reviewed instantly, and simulated licenses that never take money. Webhooks are delivered for real.

```python
from loar_universe import LoarClient

loar = LoarClient()  # reads LOAR_API_KEY; keep it out of shipped builds
sandbox = loar.universe("sandbox")

info = sandbox.access()
print(info["level"], info["license"]["summary"])

# Assets are withheld until you accept the terms. Accepting binds your
# wallet, so only do it for terms you have read and agreed to.
lic = info["license"]
if lic["acceptRequired"] and not lic["accepted"]:
    sandbox.accept_terms(lic["termsId"])

res = sandbox.manifest()
for e in res.manifest["entities"]:
    model = (e["assets"] or {}).get("model")
    print(e["name"], model and model["glbUrl"])

# Next time, skip the download if nothing changed.
again = sandbox.manifest(etag=res.etag)
assert again.not_modified
```

## Submit work

```python
sub = sandbox.submit_file(
    "ari-lowpoly.glb",            # path or bytes, up to 100MB
    kind="model",
    entityId="ent_sbx_courier",
    title="Ari, low-poly game body",
    rights="original",
    credit="Mina K.",
)
print(sub["status"])               # sandbox reviews instantly
```

Submission fields use the API's names (`entityId`, `proposedEntity`, `referenceSlot`, …), so they match the guide and the `SubmitInput` type.

## Licenses and royalties

```python
offers = sandbox.offers()
paid = next(o for o in offers if o["priceWei"] != "0")
# Real universes: pay paid["priceWei"] to paid["payoutAddress"] first.
# The sandbox accepts any well-formed hash; never send money to it.
sandbox.buy_license(paid["id"], tx_hash="0x" + "ab" * 32)

sandbox.report_royalty(
    period_start="2026-10-01T00:00:00Z",
    period_end="2026-11-01T00:00:00Z",
    gross_revenue="1200.00",
    currency="USD",
    amount_wei="1000",
    tx_hash="0x" + "cd" * 32,
)
```

## Webhooks

```python
hook = sandbox.create_webhook("https://studio.example/loar-hook", events=["submission.reviewed"])
secret = hook["secret"]  # shown once
```

Verify deliveries with the raw body, for example in Flask:

```python
from flask import request, abort
from loar_universe import parse_webhook, InvalidWebhook

@app.post("/loar-hook")
def loar_hook():
    try:
        event = parse_webhook(request.get_data(), request.headers, LOAR_WEBHOOK_SECRET)
    except InvalidWebhook:
        abort(401)
    if event["type"] == "submission.reviewed":
        ...
    return "", 204
```

## Errors

Failed calls raise `LoarApiError` with `status`, `code` (for example `FORBIDDEN` or `CONFLICT`), `message`, and `issues`. Reads are retried on 429 and 5xx (`max_retries`, default 2). Writes are never retried, so a payment is never recorded twice.

## Types

Every response and request shape is a `TypedDict` in `loar_universe.types`, generated from the server's schemas. Don't edit that file; regenerate it with:

```bash
pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts
```

## Tests

```bash
python -m unittest discover -s tests
```
