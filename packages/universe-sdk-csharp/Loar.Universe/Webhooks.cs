#nullable enable
using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Loar.Universe
{
    /// <summary>A webhook delivery body. Data depends on Type; see the API guide.</summary>
    public sealed class WebhookDelivery
    {
        [JsonProperty("event")] public string Event { get; set; } = null!;
        [JsonProperty("id")] public string Id { get; set; } = null!;
        [JsonProperty("type")] public string Type { get; set; } = null!;
        [JsonProperty("universeId")] public string UniverseId { get; set; } = null!;
        [JsonProperty("test")] public bool Test { get; set; }
        [JsonProperty("deliveredAt")] public string? DeliveredAt { get; set; }
        [JsonProperty("data")] public JToken? Data { get; set; }
    }

    public static class LoarWebhooks
    {
        /// <summary>
        /// Check a delivery's signature and age. Pass the raw request body as
        /// received, the X-Loar-Timestamp and X-Loar-Signature header values,
        /// and the whsec_… secret from webhook creation.
        /// </summary>
        public static bool Verify(
            string rawBody,
            string? timestampHeader,
            string? signatureHeader,
            string secret,
            int toleranceSeconds = 300,
            DateTimeOffset? now = null)
        {
            if (string.IsNullOrEmpty(timestampHeader) || string.IsNullOrEmpty(signatureHeader)) return false;
            if (!long.TryParse(timestampHeader, out var ts) || ts < 0) return false;
            var current = (now ?? DateTimeOffset.UtcNow).ToUnixTimeSeconds();
            if (Math.Abs(current - ts) > toleranceSeconds) return false;

            using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(secret));
            var mac = hmac.ComputeHash(Encoding.UTF8.GetBytes(timestampHeader + "." + rawBody));
            var expected = "sha256=" + ToHex(mac);
            return FixedTimeEquals(expected, signatureHeader!);
        }

        /// <summary>Verify with a header dictionary (case-insensitive names).</summary>
        public static bool Verify(string rawBody, IDictionary<string, string> headers, string secret,
            int toleranceSeconds = 300, DateTimeOffset? now = null) =>
            Verify(rawBody, Find(headers, "X-Loar-Timestamp"), Find(headers, "X-Loar-Signature"), secret,
                toleranceSeconds, now);

        /// <summary>Verify, then parse. Throws if the signature or timestamp is bad.</summary>
        public static WebhookDelivery Parse(string rawBody, IDictionary<string, string> headers, string secret,
            int toleranceSeconds = 300, DateTimeOffset? now = null)
        {
            if (!Verify(rawBody, headers, secret, toleranceSeconds, now))
                throw new InvalidOperationException("Invalid LOAR webhook signature");
            return JsonConvert.DeserializeObject<WebhookDelivery>(rawBody, LoarClient.Json)!;
        }

        private static string? Find(IDictionary<string, string> headers, string name)
        {
            foreach (var kv in headers)
                if (string.Equals(kv.Key, name, StringComparison.OrdinalIgnoreCase)) return kv.Value;
            return null;
        }

        private static string ToHex(byte[] bytes)
        {
            var sb = new StringBuilder(bytes.Length * 2);
            foreach (var b in bytes) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            if (a.Length != b.Length) return false;
            var diff = 0;
            for (var i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }
    }
}
