#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Loar.Universe
{
    /// <summary>
    /// An error response. <see cref="Code"/> is the server's code, e.g. FORBIDDEN;
    /// <see cref="Reason"/>, when set, says which rule failed, e.g. URL_NOT_FETCHABLE.
    /// </summary>
    public sealed class LoarApiException : Exception
    {
        public int Status { get; }
        public string Code { get; }
        public JArray? Issues { get; }
        public string? Reason { get; }

        public LoarApiException(
            int status,
            string code,
            string message,
            JArray? issues = null,
            string? reason = null
        )
            : base(message)
        {
            Status = status;
            Code = code;
            Issues = issues;
            Reason = reason;
        }
    }

    /// <summary>Result of <see cref="UniverseClient.ManifestAsync"/>.</summary>
    public sealed class ManifestResult
    {
        /// <summary>True when the ETag you sent still matches: nothing changed.</summary>
        public bool NotModified { get; set; }
        public string? ETag { get; set; }
        public Manifest? Manifest { get; set; }
    }

    public sealed class LoarClientOptions
    {
        public string BaseUrl { get; set; } = "https://api.loar.fun";
        /// <summary>Retries for 429 and 5xx on reads. Writes are never retried.</summary>
        public int MaxRetries { get; set; } = 2;
        public TimeSpan Timeout { get; set; } = TimeSpan.FromSeconds(60);
        /// <summary>Bring your own HttpClient (tests, proxies). Its timeout is left alone.</summary>
        public HttpClient? HttpClient { get; set; }
    }

    /// <summary>
    /// Client for the LOAR Universe API. Use it from editor tools, build
    /// pipelines, and servers: never put an API key in a shipped game.
    /// </summary>
    public sealed class LoarClient : IDisposable
    {
        internal static readonly JsonSerializerSettings Json = new JsonSerializerSettings
        {
            NullValueHandling = NullValueHandling.Ignore,
            MissingMemberHandling = MissingMemberHandling.Ignore,
            DateParseHandling = DateParseHandling.None,
        };

        private readonly HttpClient _http;
        private readonly bool _ownsHttp;
        private readonly string _apiKey;
        private readonly string _baseUrl;
        private readonly int _maxRetries;

        public LoarClient(string apiKey, LoarClientOptions? options = null)
        {
            if (string.IsNullOrWhiteSpace(apiKey)) throw new ArgumentException("An API key is required", nameof(apiKey));
            options ??= new LoarClientOptions();
            _apiKey = apiKey;
            _baseUrl = options.BaseUrl.TrimEnd('/');
            _maxRetries = Math.Max(0, options.MaxRetries);
            if (options.HttpClient != null)
            {
                _http = options.HttpClient;
            }
            else
            {
                _http = new HttpClient { Timeout = options.Timeout };
                _ownsHttp = true;
            }
        }

        /// <summary>Everything you can do in one universe. "sandbox" is a free demo.</summary>
        public UniverseClient Universe(string universeId) => new UniverseClient(this, universeId);

        public void Dispose()
        {
            if (_ownsHttp) _http.Dispose();
        }

        internal async Task<HttpResponseMessage> SendAsync(
            HttpMethod method,
            string path,
            IDictionary<string, string?>? query,
            Func<HttpContent?>? content,
            IDictionary<string, string>? headers,
            int[]? passStatus,
            CancellationToken ct)
        {
            var url = _baseUrl + path;
            var pairs = query?.Where(kv => kv.Value != null)
                .Select(kv => Uri.EscapeDataString(kv.Key) + "=" + Uri.EscapeDataString(kv.Value!))
                .ToList();
            if (pairs != null && pairs.Count > 0) url += "?" + string.Join("&", pairs);

            // Only reads are safe to repeat: a write could record a payment twice.
            var attempts = method == HttpMethod.Get ? _maxRetries + 1 : 1;
            HttpResponseMessage? res = null;
            for (var attempt = 0; attempt < attempts; attempt++)
            {
                res?.Dispose();
                using var req = new HttpRequestMessage(method, url);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
                req.Headers.UserAgent.ParseAdd("loar-universe-csharp/0.1.0");
                if (headers != null)
                    foreach (var h in headers) req.Headers.TryAddWithoutValidation(h.Key, h.Value);
                req.Content = content?.Invoke();
                res = await _http.SendAsync(req, ct).ConfigureAwait(false);
                var status = (int)res.StatusCode;
                var retryable = status == 429 || status >= 500;
                if (!retryable || attempt == attempts - 1) break;
                var delay = res.Headers.RetryAfter?.Delta ?? TimeSpan.FromMilliseconds(500 * Math.Pow(2, attempt));
                await Task.Delay(delay, ct).ConfigureAwait(false);
            }

            var code = (int)res!.StatusCode;
            if ((code >= 200 && code < 300) || (passStatus != null && passStatus.Contains(code))) return res;
            var error = await ToErrorAsync(res).ConfigureAwait(false);
            res.Dispose();
            throw error;
        }

        internal async Task<T> JsonAsync<T>(
            HttpMethod method,
            string path,
            object? body = null,
            IDictionary<string, string?>? query = null,
            CancellationToken ct = default)
        {
            Func<HttpContent?>? content = body == null
                ? null
                : () => new StringContent(JsonConvert.SerializeObject(body, Json), Encoding.UTF8, "application/json");
            using var res = await SendAsync(method, path, query, content, null, null, ct).ConfigureAwait(false);
            return await ReadAsync<T>(res).ConfigureAwait(false);
        }

        internal static async Task<T> ReadAsync<T>(HttpResponseMessage res)
        {
            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            return JsonConvert.DeserializeObject<T>(text, Json)!;
        }

        private static async Task<LoarApiException> ToErrorAsync(HttpResponseMessage res)
        {
            var status = (int)res.StatusCode;
            var code = "HTTP_" + status;
            var message = res.ReasonPhrase ?? ("Request failed with " + status);
            JArray? issues = null;
            string? reason = null;
            try
            {
                var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
                if (JToken.Parse(text) is JObject obj && obj["error"] is JObject err)
                {
                    code = (string?)err["code"] ?? code;
                    message = (string?)err["message"] ?? message;
                    issues = err["issues"] as JArray;
                    reason = (string?)err["reason"];
                }
            }
            catch (JsonException)
            {
                // Not JSON: keep the status line.
            }
            return new LoarApiException(status, code, message, issues, reason);
        }
    }

    /// <summary>One universe. Get it with <see cref="LoarClient.Universe"/>.</summary>
    public sealed class UniverseClient
    {
        private static readonly HttpMethod Patch = new HttpMethod("PATCH");
        private readonly LoarClient _c;
        private readonly string _base;

        public string Id { get; }

        internal UniverseClient(LoarClient client, string universeId)
        {
            _c = client;
            Id = universeId;
            _base = "/v1/universes/" + Uri.EscapeDataString(universeId);
        }

        private static string Seg(string s) => Uri.EscapeDataString(s);

        // ── Read ─────────────────────────────────────────────────────────

        /// <summary>Your access level, usage terms, and how to get more.</summary>
        public Task<AccessSummary> AccessAsync(CancellationToken ct = default) =>
            _c.JsonAsync<AccessSummary>(HttpMethod.Get, _base, ct: ct);

        /// <summary>The whole universe. Pass the last ETag to skip unchanged canon.</summary>
        public async Task<ManifestResult> ManifestAsync(
            IEnumerable<string>? kinds = null,
            bool? assets = null,
            string? etag = null,
            CancellationToken ct = default)
        {
            var kindList = kinds?.ToList();
            var query = new Dictionary<string, string?>
            {
                ["kinds"] = kindList != null && kindList.Count > 0 ? string.Join(",", kindList) : null,
                ["assets"] = assets == null ? null : (assets.Value ? "1" : "0"),
            };
            var headers = etag != null ? new Dictionary<string, string> { ["If-None-Match"] = etag } : null;
            using var res = await _c.SendAsync(HttpMethod.Get, _base + "/manifest", query, null, headers, new[] { 304 }, ct)
                .ConfigureAwait(false);
            if (res.StatusCode == HttpStatusCode.NotModified)
                return new ManifestResult { NotModified = true, ETag = etag };
            return new ManifestResult
            {
                NotModified = false,
                ETag = res.Headers.ETag?.ToString(),
                Manifest = await LoarClient.ReadAsync<Manifest>(res).ConfigureAwait(false),
            };
        }

        /// <summary>
        /// Production status of every entity: which stages (reference, model, rig, gear) are
        /// done, missing, blocked or in review, and what to make next.
        /// </summary>
        public Task<ProductionReport> ProductionAsync(
            IEnumerable<string>? kinds = null,
            IEnumerable<string>? missing = null,
            bool incompleteOnly = false,
            CancellationToken ct = default) =>
            _c.JsonAsync<ProductionReport>(HttpMethod.Get, _base + "/production",
                query: new Dictionary<string, string?>
                {
                    ["kinds"] = kinds == null ? null : string.Join(",", kinds),
                    ["missing"] = missing == null ? null : string.Join(",", missing),
                    ["incomplete"] = incompleteOnly ? "1" : null,
                }, ct: ct);

        public Task<ManifestEntity> EntityAsync(string entityId, CancellationToken ct = default) =>
            _c.JsonAsync<ManifestEntity>(HttpMethod.Get, _base + "/entities/" + Seg(entityId), ct: ct);

        // ── Terms and access ─────────────────────────────────────────────

        /// <summary>Moments a character can be placed at, in story order.</summary>
        public Task<List<StoryPoint>> StoryPointsAsync(CancellationToken ct = default) =>
            _c.JsonAsync<List<StoryPoint>>(HttpMethod.Get, _base + "/story-points", ct: ct);

        /// <summary>Characters the universe offers to games.</summary>
        public Task<List<EntityRef>> NpcsAsync(CancellationToken ct = default) =>
            _c.JsonAsync<List<EntityRef>>(HttpMethod.Get, _base + "/npcs", ct: ct);

        /// <summary>Whether you can use a character as an NPC, and what is missing.</summary>
        public Task<NpcStatus> NpcStatusAsync(string characterId, CancellationToken ct = default) =>
            _c.JsonAsync<NpcStatus>(HttpMethod.Get, _base + "/characters/" + Seg(characterId) + "/npc", ct: ct);

        /// <summary>
        /// What a character says back. They know only what they would know at StoryPoint.
        /// Nothing is stored: pass History each time. Without a Message they speak first.
        /// </summary>
        public Task<NpcReply> DialogueAsync(string characterId, NpcDialogueInput input, CancellationToken ct = default) =>
            _c.JsonAsync<NpcReply>(HttpMethod.Post, _base + "/characters/" + Seg(characterId) + "/dialogue", input, ct: ct);

        /// <summary>
        /// Quests a character would give, checked against canon. This can take minutes:
        /// raise <see cref="LoarClientOptions.Timeout"/> and generate them ahead of play.
        /// </summary>
        public Task<QuestList> QuestsAsync(string characterId, NpcQuestsInput? input = null, CancellationToken ct = default) =>
            _c.JsonAsync<QuestList>(HttpMethod.Post, _base + "/characters/" + Seg(characterId) + "/quests", input ?? new NpcQuestsInput(), ct: ct);

        /// <summary>Short lines a character says as players pass by. Generate them ahead of play.</summary>
        public Task<BarkList> BarksAsync(string characterId, NpcBarksInput? input = null, CancellationToken ct = default) =>
            _c.JsonAsync<BarkList>(HttpMethod.Post, _base + "/characters/" + Seg(characterId) + "/barks", input ?? new NpcBarksInput(), ct: ct);

        /// <summary>Two to four characters talking to each other. Generate it ahead of play.</summary>
        public Task<NpcScene> SceneAsync(NpcSceneInput input, CancellationToken ct = default) =>
            _c.JsonAsync<NpcScene>(HttpMethod.Post, _base + "/scenes", input, ct: ct);

        /// <summary>What a character remembers about one of your players. playerId is your own id for them.</summary>
        public Task<NpcPlayer> PlayerAsync(string characterId, string playerId, CancellationToken ct = default) =>
            _c.JsonAsync<NpcPlayer>(HttpMethod.Get, PlayerPath(characterId, playerId), ct: ct);

        /// <summary>Tell a character what a player did in your game.</summary>
        public Task<NpcPlayer> RememberPlayerAsync(string characterId, string playerId, NpcRememberInput input, CancellationToken ct = default) =>
            _c.JsonAsync<NpcPlayer>(new HttpMethod("PATCH"), PlayerPath(characterId, playerId), input, ct: ct);

        /// <summary>Give a player a quest without a conversation. Safe to repeat.</summary>
        public Task<NpcPlayer> StartQuestAsync(string characterId, string playerId, NpcStartQuestInput input, CancellationToken ct = default) =>
            _c.JsonAsync<NpcPlayer>(HttpMethod.Post, PlayerPath(characterId, playerId) + "/quests", input, ct: ct);

        /// <summary>Report how far a player is with a quest. Progress holds totals, one for each objective.</summary>
        public Task<QuestReport> ReportQuestAsync(string characterId, string playerId, string questId, NpcReportQuestInput input, CancellationToken ct = default) =>
            _c.JsonAsync<QuestReport>(new HttpMethod("PATCH"), PlayerPath(characterId, playerId) + "/quests/" + Seg(questId), input, ct: ct);

        /// <summary>Delete what a character remembers about a player.</summary>
        public Task ForgetPlayerAsync(string characterId, string playerId, CancellationToken ct = default) =>
            _c.JsonAsync<object>(HttpMethod.Delete, PlayerPath(characterId, playerId), ct: ct);

        private string PlayerPath(string characterId, string playerId) =>
            _base + "/characters/" + Seg(characterId) + "/players/" + Seg(playerId);

        /// <summary>Accept usage terms. Binding on your account: only accept what you agreed to.</summary>
        public Task<LicenseBlock> AcceptTermsAsync(string termsId, CancellationToken ct = default) =>
            _c.JsonAsync<LicenseBlock>(HttpMethod.Post, _base + "/terms/accept", new AcceptTermsInput { TermsId = termsId }, ct: ct);

        public Task<Grant> RequestAccessAsync(RequestAccessInput? input = null, CancellationToken ct = default) =>
            _c.JsonAsync<Grant>(HttpMethod.Post, _base + "/access-requests", input ?? new RequestAccessInput(), ct: ct);

        // ── Submissions ──────────────────────────────────────────────────

        public Task<List<Submission>> ListSubmissionsAsync(string? status = null, CancellationToken ct = default) =>
            _c.JsonAsync<List<Submission>>(HttpMethod.Get, _base + "/submissions",
                query: new Dictionary<string, string?> { ["status"] = status }, ct: ct);

        public Task<Submission> SubmitAsync(SubmitInput input, CancellationToken ct = default) =>
            _c.JsonAsync<Submission>(HttpMethod.Post, _base + "/submissions", input, ct: ct);

        /// <summary>One submission; Status and Review change when the owner decides.</summary>
        public Task<Submission> GetSubmissionAsync(string submissionId, CancellationToken ct = default) =>
            _c.JsonAsync<Submission>(HttpMethod.Get, _base + "/submissions/" + Seg(submissionId), ct: ct);

        public Task<Submission> WithdrawSubmissionAsync(string submissionId, CancellationToken ct = default) =>
            _c.JsonAsync<Submission>(HttpMethod.Delete, _base + "/submissions/" + Seg(submissionId), ct: ct);

        /// <summary>Upload a file (up to 100MB) and get a URL for a submission. Not a submission by itself.</summary>
        public async Task<Upload> UploadAsync(byte[] data, string filename, CancellationToken ct = default)
        {
            if (string.IsNullOrEmpty(filename)) throw new ArgumentException("A filename is required", nameof(filename));
            HttpContent Body()
            {
                var c = new ByteArrayContent(data);
                c.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
                return c;
            }
            using var res = await _c.SendAsync(HttpMethod.Post, _base + "/uploads",
                new Dictionary<string, string?> { ["filename"] = filename }, Body, null, null, ct).ConfigureAwait(false);
            return await LoarClient.ReadAsync<Upload>(res).ConfigureAwait(false);
        }

        /// <summary>Upload a file from disk.</summary>
        public async Task<Upload> UploadFileAsync(string path, CancellationToken ct = default)
        {
            var bytes = await Task.Run(() => File.ReadAllBytes(path), ct).ConfigureAwait(false);
            return await UploadAsync(bytes, Path.GetFileName(path), ct).ConfigureAwait(false);
        }

        /// <summary>Upload a file from disk, then submit it for review. Url and MimeType are filled in.</summary>
        public async Task<Submission> SubmitFileAsync(string path, SubmitInput input, CancellationToken ct = default)
        {
            var up = await UploadFileAsync(path, ct).ConfigureAwait(false);
            input.Url = up.Url;
            input.MimeType = up.MimeType;
            input.DataBase64 = null;
            return await SubmitAsync(input, ct).ConfigureAwait(false);
        }

        // ── Licenses ─────────────────────────────────────────────────────

        public Task<List<Offer>> OffersAsync(CancellationToken ct = default) =>
            _c.JsonAsync<List<Offer>>(HttpMethod.Get, _base + "/offers", ct: ct);

        /// <summary>Take up a free offer.</summary>
        public Task<License> BuyLicenseAsync(BuyLicenseInput input, CancellationToken ct = default) =>
            _c.JsonAsync<License>(HttpMethod.Post, _base + "/licenses", input, ct: ct);

        public Task<List<License>> LicensesAsync(CancellationToken ct = default) =>
            _c.JsonAsync<List<License>>(HttpMethod.Get, _base + "/licenses", ct: ct);

        public Task<List<RoyaltyReport>> RoyaltiesAsync(CancellationToken ct = default) =>
            _c.JsonAsync<List<RoyaltyReport>>(HttpMethod.Get, _base + "/royalties", ct: ct);

        // ── Webhooks ─────────────────────────────────────────────────────

        public Task<List<Webhook>> ListWebhooksAsync(CancellationToken ct = default) =>
            _c.JsonAsync<List<Webhook>>(HttpMethod.Get, _base + "/webhooks", ct: ct);

        /// <summary>The returned Secret is shown once. Store it to verify deliveries.</summary>
        public Task<WebhookWithSecret> CreateWebhookAsync(CreateWebhookInput input, CancellationToken ct = default) =>
            _c.JsonAsync<WebhookWithSecret>(HttpMethod.Post, _base + "/webhooks", input, ct: ct);

        public Task<WebhookUpdated> UpdateWebhookAsync(string webhookId, UpdateWebhookInput patch, CancellationToken ct = default) =>
            _c.JsonAsync<WebhookUpdated>(Patch, _base + "/webhooks/" + Seg(webhookId), patch, ct: ct);

        public Task<JObject> DeleteWebhookAsync(string webhookId, CancellationToken ct = default) =>
            _c.JsonAsync<JObject>(HttpMethod.Delete, _base + "/webhooks/" + Seg(webhookId), ct: ct);

        public Task<JObject> TestWebhookAsync(string webhookId, CancellationToken ct = default) =>
            _c.JsonAsync<JObject>(HttpMethod.Post, _base + "/webhooks/" + Seg(webhookId) + "/test", ct: ct);
    }
}
