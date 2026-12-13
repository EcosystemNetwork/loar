# Loar.Universe (C#)

C# client for the LOAR Universe API. Use it in Unity editor tools, build pipelines, and game servers to pull a universe's canon and game-ready assets, accept its usage terms, buy licenses, submit work for review, and verify webhooks.

- .NET Standard 2.1: Unity 2021.2+, .NET Core 3.0+, .NET 5+.
- One dependency: Newtonsoft.Json. In Unity, install `com.unity.nuget.newtonsoft-json` from the Package Manager.
- Async (`Task`) and built on `HttpClient`.

**Keys stay out of players.** An API key acts as your wallet. Use this client in the editor, at build time, or on your server. Never use it in a shipped game build, and never in WebGL players. Download the assets at build time and ship those instead.

The full guide is [docs/universe-api.md](../../docs/universe-api.md). The OpenAPI 3.1 document is at `https://api.loar.fun/v1/openapi.json`.

## Install

- **Unity:** copy the `Loar.Universe` folder (the `.cs` files) into an `Editor/` folder in your project, and install Newtonsoft.Json from the Package Manager.
- **.NET:** reference `Loar.Universe/Loar.Universe.csproj`, or build it and reference `Loar.Universe.dll`.

## Try it in the sandbox

`"sandbox"` is a built-in demo universe that works with any key. It has real rigged glTF models, submissions reviewed instantly, and simulated licenses that never take money. Webhooks are delivered for real.

```csharp
using Loar.Universe;

using var loar = new LoarClient(Environment.GetEnvironmentVariable("LOAR_API_KEY")!);
var sandbox = loar.Universe("sandbox");

var access = await sandbox.AccessAsync();
Console.WriteLine($"{access.Level}: {access.License.Summary}");

// Assets are withheld until you accept the terms. Accepting binds your
// wallet, so only do it for terms you have read and agreed to.
if (access.License.AcceptRequired && !access.License.Accepted && access.License.TermsId != null)
    await sandbox.AcceptTermsAsync(access.License.TermsId);

var res = await sandbox.ManifestAsync();
foreach (var e in res.Manifest!.Entities)
    Console.WriteLine($"{e.Name}: {e.Assets?.Model?.GlbUrl}");

// Next time, skip the download if nothing changed.
var again = await sandbox.ManifestAsync(etag: res.ETag);
// again.NotModified == true
```

## Unity editor: pull models into the project

```csharp
// Assets/Editor/LoarSync.cs
using System.IO;
using System.Net.Http;
using Loar.Universe;
using UnityEditor;
using UnityEngine;

public static class LoarSync
{
    [MenuItem("LOAR/Pull universe models")]
    public static async void Pull()
    {
        var key = EditorPrefs.GetString("LOAR_API_KEY"); // per-machine, not in the repo
        using var loar = new LoarClient(key);
        var universe = loar.Universe("sandbox");
        var res = await universe.ManifestAsync(etag: EditorPrefs.GetString("LOAR_ETAG", null));
        if (res.NotModified) { Debug.Log("LOAR: up to date"); return; }

        using var http = new HttpClient();
        Directory.CreateDirectory("Assets/Loar/Models");
        foreach (var e in res.Manifest!.Entities)
        {
            var url = e.Assets?.Model?.GlbUrl;
            if (url == null) continue;
            var bytes = await http.GetByteArrayAsync(url);
            File.WriteAllBytes($"Assets/Loar/Models/{e.Id}.glb", bytes); // import with glTFast
        }
        EditorPrefs.SetString("LOAR_ETAG", res.ETag);
        AssetDatabase.Refresh();
    }
}
```

## Submit work

```csharp
var sub = await sandbox.SubmitFileAsync("Exports/ari-lowpoly.glb", new SubmitInput
{
    Kind = "model",
    EntityId = "ent_sbx_courier",
    Title = "Ari, low-poly game body",
    Rights = "original",
    Credit = "Mina K.",
});
Console.WriteLine(sub.Status); // the sandbox reviews instantly
```

## Licenses and webhooks

```csharp
var offers = await sandbox.OffersAsync();
// Real universes: pay PriceWei to PayoutAddress from your wallet first.
// The sandbox accepts any well-formed hash; never send money to it.
await sandbox.BuyLicenseAsync(new BuyLicenseInput { OfferId = "sbx_offer_eval" });

var hook = await sandbox.CreateWebhookAsync(new CreateWebhookInput
{
    Url = "https://studio.example/loar-hook",
    Events = new() { WebhookEvents.SubmissionReviewed },
});
// hook.Secret is shown once.
```

Verify a delivery in ASP.NET Core with the raw body:

```csharp
app.MapPost("/loar-hook", async (HttpRequest req) =>
{
    using var reader = new StreamReader(req.Body);
    var raw = await reader.ReadToEndAsync();
    var headers = req.Headers.ToDictionary(h => h.Key, h => h.Value.ToString());
    if (!LoarWebhooks.Verify(raw, headers, secret)) return Results.Unauthorized();
    var delivery = LoarWebhooks.Parse(raw, headers, secret);
    return Results.NoContent();
});
```

## Errors

Failed calls throw `LoarApiException` with `Status`, `Code` (for example `FORBIDDEN` or `CONFLICT`), `Message`, and `Issues`. Reads are retried on 429 and 5xx (`MaxRetries`, default 2). Writes are never retried, so a payment is never recorded twice.

Fields with a fixed set of values (`Level`, `Status`, `Kind`, …) are strings, and their allowed values are listed in the XML docs. A value added on the server later will not break a tool you have already shipped.

## Types and tests

`Types.g.cs` is generated from the server's schemas. Don't edit it; regenerate it with `pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts`. The tests deserialize real sandbox output and check a webhook signed by the server:

```bash
cd Loar.Universe.Tests && dotnet run
```
