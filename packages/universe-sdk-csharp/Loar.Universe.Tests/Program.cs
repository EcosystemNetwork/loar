#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Loar.Universe;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

// Plain test runner: `dotnet run` exits non-zero if any test fails.
var tests = new List<(string Name, Func<Task> Run)>
{
    ("sends the key and escapes ids", Tests.SendsKeyAndEscapesIds),
    ("manifest ETag and 304", Tests.ManifestETag),
    ("deserializes a real sandbox manifest", Tests.RealManifest),
    ("deserializes real sandbox offers", Tests.RealOffers),
    ("errors carry the server code", Tests.Errors),
    ("retries reads, never writes", Tests.Retries),
    ("optional input fields are omitted", Tests.OmitsNulls),
    ("uploads raw bytes then submits the url", Tests.UploadThenSubmit),
    ("verifies what the server signs", Tests.WebhookVector),
    ("rejects bad webhooks", Tests.WebhookRejects),
};

var failed = 0;
foreach (var (name, run) in tests)
{
    try
    {
        await run();
        Console.WriteLine($"  ok    {name}");
    }
    catch (Exception e)
    {
        failed++;
        Console.WriteLine($"  FAIL  {name}: {e.GetType().Name}: {e.Message}");
    }
}
Console.WriteLine($"{tests.Count - failed} passed, {failed} failed");
return failed == 0 ? 0 : 1;

sealed class Fake : HttpMessageHandler
{
    private readonly Queue<Func<HttpRequestMessage, HttpResponseMessage>> _responses = new();
    private Func<HttpRequestMessage, HttpResponseMessage>? _last;
    public readonly List<(HttpRequestMessage Req, string? Body)> Calls = new();

    public Fake Then(Func<HttpRequestMessage, HttpResponseMessage> f)
    {
        _responses.Enqueue(f);
        return this;
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
    {
        var body = req.Content == null ? null : await req.Content.ReadAsStringAsync(ct);
        Calls.Add((req, body));
        _last = _responses.Count > 0 ? _responses.Dequeue() : _last;
        return _last!(req);
    }

    public static HttpResponseMessage Json(object body, int status = 200) =>
        new((HttpStatusCode)status)
        {
            Content = new StringContent(body is string s ? s : JsonConvert.SerializeObject(body), Encoding.UTF8, "application/json"),
        };
}

static class Tests
{
    // Signed by the server's own code (apps/server/src/lib/webhooks.ts) with a test-only key.
    const string Secret = "whsec_7ab506a2829d56b76b9c2b711f304d67bc474985aa56e09ee6c3403d0c021fe3"; // gitleaks:allow
    const string Body = "{\"event\":\"universe.submission.reviewed\",\"id\":\"evt_vector\",\"type\":\"submission.reviewed\",\"universeId\":\"sandbox\",\"test\":false,\"data\":{\"status\":\"approved\"}}";
    const long Ts = 1765531200;
    const string Signature = "sha256=f63ea8d87f4145c40f9288f9527cb87ce10eb7bef4e7943dfcc9a1a3cef5766b";

    static (LoarClient, Fake) Client(Fake fake, int retries = 2) =>
        (new LoarClient("loar_test", new LoarClientOptions
        {
            BaseUrl = "https://api.test/",
            HttpClient = new HttpClient(fake),
            MaxRetries = retries,
        }), fake);

    static void Eq<T>(T expected, T actual, string what)
    {
        if (!EqualityComparer<T>.Default.Equals(expected, actual))
            throw new Exception($"{what}: expected {expected}, got {actual}");
    }

    static void True(bool cond, string what)
    {
        if (!cond) throw new Exception(what);
    }

    static string Fixture(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, name));

    public static async Task SendsKeyAndEscapesIds()
    {
        var (loar, fake) = Client(new Fake().Then(_ => Fake.Json(new { level = "grant" })));
        var access = await loar.Universe("0xAbC/evil").AccessAsync();
        Eq("grant", access.Level, "level");
        Eq("https://api.test/v1/universes/0xAbC%2Fevil", fake.Calls[0].Req.RequestUri!.AbsoluteUri, "url");
        Eq("Bearer loar_test", fake.Calls[0].Req.Headers.Authorization!.ToString(), "auth");
    }

    public static async Task ManifestETag()
    {
        var fake = new Fake()
            .Then(_ =>
            {
                var r = Fake.Json(Fixture("sandbox-manifest.json"));
                r.Headers.ETag = new System.Net.Http.Headers.EntityTagHeaderValue("\"v1\"", true);
                return r;
            })
            .Then(req =>
            {
                Eq("W/\"v1\"", req.Headers.IfNoneMatch.ToString(), "If-None-Match");
                return new HttpResponseMessage(HttpStatusCode.NotModified);
            });
        var (loar, _) = Client(fake);
        var u = loar.Universe("sandbox");
        var first = await u.ManifestAsync(new[] { "person", "place" }, assets: false);
        True(!first.NotModified && first.Manifest != null, "first fetch has a manifest");
        Eq("W/\"v1\"", first.ETag, "etag");
        Eq("?kinds=person%2Cplace&assets=0", fake.Calls[0].Req.RequestUri!.Query, "query");
        var second = await u.ManifestAsync(etag: first.ETag);
        True(second.NotModified && second.Manifest == null, "second is not modified");
    }

    public static Task RealManifest()
    {
        var m = JsonConvert.DeserializeObject<Manifest>(Fixture("sandbox-manifest.json"))!;
        Eq("sandbox", m.Universe.Id, "universe id");
        True(m.Entities.Count >= 5, "entities");
        var fox = m.Entities.Single(e => e.Id == "ent_sbx_ember");
        True(fox.Assets?.Model?.Rigged == true, "fox is rigged");
        True(fox.Assets!.Model!.GlbUrl.EndsWith("/Fox.glb"), "fox glb");
        True(fox.Fields["animationClips"] is JArray clips && clips.Count == 3, "fox clips field");
        True(m.Relations.Count > 0, "relations");
        True(m.Style.LoreRules.Count == 2, "lore rules");
        return Task.CompletedTask;
    }

    public static Task RealOffers()
    {
        var offers = JsonConvert.DeserializeObject<List<Offer>>(Fixture("sandbox-offers.json"))!;
        var paid = offers.Single(o => o.PriceWei != "0");
        Eq(500, paid.Terms.RoyaltyBps, "royalty");
        Eq("SANDBOX-DO-NOT-PAY", paid.PayoutAddress, "payout");
        True(offers.Any(o => o.DurationDays == 30), "duration");
        return Task.CompletedTask;
    }

    public static async Task Errors()
    {
        var (loar, _) = Client(new Fake().Then(_ =>
            Fake.Json(new { error = new { code = "CONFLICT", message = "The terms changed" } }, 409)));
        try
        {
            await loar.Universe("u1").AcceptTermsAsync("trm_old");
            throw new Exception("expected LoarApiException");
        }
        catch (LoarApiException e)
        {
            Eq(409, e.Status, "status");
            Eq("CONFLICT", e.Code, "code");
            Eq("The terms changed", e.Message, "message");
        }
    }

    public static async Task Retries()
    {
        var n = 0;
        var (loar, fake) = Client(new Fake().Then(_ => ++n < 3 ? Fake.Json(new { }, 503) : Fake.Json(new object[0])));
        var offers = await loar.Universe("u1").OffersAsync();
        Eq(0, offers.Count, "offers");
        Eq(3, fake.Calls.Count, "read attempts");

        var (loar2, fake2) = Client(new Fake().Then(_ => Fake.Json(new { }, 503)));
        try
        {
            await loar2.Universe("u1").BuyLicenseAsync(new BuyLicenseInput { OfferId = "o1", TxHash = "0x" + new string('a', 64) });
            throw new Exception("expected LoarApiException");
        }
        catch (LoarApiException e)
        {
            Eq(503, e.Status, "status");
        }
        Eq(1, fake2.Calls.Count, "write attempts");
    }

    public static async Task OmitsNulls()
    {
        var (loar, fake) = Client(new Fake().Then(_ => Fake.Json(new { id = "d1" }, 201)));
        await loar.Universe("sandbox").BuyLicenseAsync(new BuyLicenseInput { OfferId = "sbx_offer_eval" });
        Eq("{\"offerId\":\"sbx_offer_eval\"}", fake.Calls[0].Body, "body");
    }

    public static async Task UploadThenSubmit()
    {
        var fake = new Fake()
            .Then(_ => Fake.Json(new { url = "https://cdn.test/ari.glb", bytes = 3, contentHash = "h", mimeType = "model/gltf-binary" }, 201))
            .Then(_ => Fake.Json(new { id = "s1", status = "approved" }, 201));
        var (loar, _) = Client(fake);
        var path = Path.Combine(Path.GetTempPath(), $"ari-{Guid.NewGuid():N}.glb");
        await File.WriteAllBytesAsync(path, new byte[] { 1, 2, 3 });
        try
        {
            var sub = await loar.Universe("sandbox").SubmitFileAsync(path, new SubmitInput
            {
                Kind = "model",
                EntityId = "ent_sbx_courier",
                Title = "Ari, low-poly",
                Rights = "original",
            });
            Eq("approved", sub.Status, "status");
        }
        finally
        {
            File.Delete(path);
        }
        var upload = fake.Calls[0].Req;
        True(upload.RequestUri!.Query.StartsWith("?filename=ari-"), "filename query");
        Eq("application/octet-stream", upload.Content!.Headers.ContentType!.MediaType, "content type");
        var submitted = JObject.Parse(fake.Calls[1].Body!);
        Eq("https://cdn.test/ari.glb", (string?)submitted["url"], "url");
        Eq("model/gltf-binary", (string?)submitted["mimeType"], "mimeType");
        True(submitted["dataBase64"] == null, "no dataBase64");
    }

    public static Task WebhookVector()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(Ts + 10);
        var headers = new Dictionary<string, string>
        {
            ["x-loar-timestamp"] = Ts.ToString(),
            ["X-Loar-Signature"] = Signature,
        };
        True(LoarWebhooks.Verify(Body, headers, Secret, now: now), "verify");
        var delivery = LoarWebhooks.Parse(Body, headers, Secret, now: now);
        Eq("submission.reviewed", delivery.Type, "type");
        Eq("approved", (string?)delivery.Data!["status"], "data");
        return Task.CompletedTask;
    }

    public static Task WebhookRejects()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(Ts);
        True(!LoarWebhooks.Verify(Body + " ", Ts.ToString(), Signature, Secret, now: now), "tampered body");
        True(!LoarWebhooks.Verify(Body, Ts.ToString(), Signature, "whsec_wrong", now: now), "wrong secret");
        True(!LoarWebhooks.Verify(Body, Ts.ToString(), Signature, Secret, now: now.AddSeconds(301)), "too old");
        True(!LoarWebhooks.Verify(Body, null, Signature, Secret, now: now), "no timestamp");
        return Task.CompletedTask;
    }
}
