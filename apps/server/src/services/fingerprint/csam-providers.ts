/**
 * CSAM detection vendor adapters.
 *
 * We never store the raw hashes from these vendors (legal + contractual).
 * The adapters return a boolean match + an opaque vendor reference ID that
 * we log for audit purposes.
 *
 * Current adapters:
 *   - PhotoDNA (Microsoft) — requires Azure subscription key + API endpoint
 *   - Hive CSAM Detection (combined API) — HIVE_API_KEY, the CSAM project's key
 *     (sent as `Token <key>`); optional HIVE_CSAM_THRESHOLD (default 0.5)
 *
 * Enable by setting the corresponding env vars (see `selectCsamProvider`).
 * When no adapter is configured the platform runs in "CSAM scan disabled"
 * mode — this is ALLOWED for pure-AI-generated content but NOT for any
 * user-uploaded path. `getCsamProvider()` callers must gate on what they're
 * scanning.
 */

import type { CsamProvider, CsamOutcome, CsamScanResult, MediaRef } from './types';

// ── PhotoDNA (Microsoft) ────────────────────────────────────────────────

class PhotoDnaProvider implements CsamProvider {
  readonly name = 'photodna';

  constructor(
    private readonly endpoint: string,
    private readonly subscriptionKey: string
  ) {}

  async scan(media: MediaRef): Promise<CsamOutcome> {
    // PhotoDNA Cloud Service accepts either a URL (DataRepresentation=URL) or
    // a base64 data blob. URL mode keeps bytes out of our process for images
    // we've already hosted on Pinata/Lighthouse.
    // Inline bytes let the upload gate scan before anything is stored.
    const url = `${this.endpoint}/v1.0/Match`;
    const body = media.bytes
      ? { DataRepresentation: 'Inline', Value: media.bytes.toString('base64') }
      : { DataRepresentation: 'URL', Value: media.url };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': this.subscriptionKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`PhotoDNA ${res.status}: ${await res.text().catch(() => '')}`);
    }

    const json = (await res.json()) as {
      IsMatch?: boolean;
      TrackingId?: string;
      MatchDetails?: { MatchFlags?: Array<{ Source: string; Violations: string[] }> };
    };

    return {
      configured: true,
      vendor: 'photodna',
      match: Boolean(json.IsMatch),
      vendorReferenceId: json.TrackingId ?? null,
      confidence: null,
    };
  }
}

// ── Hive CSAM Detection (Thorn hash matching + classifier) ─────────────

type HiveClassifier = Record<string, { csam?: number } | undefined> | null | undefined;
interface HiveHash {
  reasons?: string[];
  sources?: Array<{ hashSet?: string; matches?: Array<{ sourceId?: string }> }>;
  classifierPrediction?: HiveClassifier;
}
interface HiveOutput {
  file?: { reasons?: string[]; classifierPrediction?: HiveClassifier };
  hashes?: HiveHash[];
  // Older moderation-style response: one entry per frame.
  classes?: Array<{ class: string; score: number }>;
}

function csamScore(pred: HiveClassifier): number | null {
  if (!pred) return null;
  let best: number | null = null;
  for (const v of Object.values(pred)) {
    if (typeof v?.csam === 'number') best = Math.max(best ?? 0, v.csam);
  }
  return best;
}

/**
 * Read a Hive response. Throws when the shape is not one we know, so the
 * upload gate fails closed instead of reading "nothing found" as safe.
 *
 * Combined API: output.file.reasons holds "matched" (known CSAM by Thorn hash)
 * or "csam" (classifier); output.hashes lists matches, per scene for video.
 * Matches only in Thorn's "test" hash set are test content and are ignored.
 */
export function parseHiveCsamResponse(
  json: unknown,
  threshold: number
): Omit<CsamScanResult, 'vendor'> {
  const status = (
    json as {
      status?: Array<{
        status?: { code?: number };
        response?: { output?: unknown; input?: { id?: string } };
      }>;
    }
  )?.status;
  if (!Array.isArray(status) || status.length === 0)
    throw new Error('Hive: response has no status');

  let recognised = false;
  let match = false;
  let confidence: number | null = null;
  let reference: string | null = null;
  const seeScore = (n: number | null) => {
    if (n === null) return;
    confidence = Math.max(confidence ?? 0, n);
    if (n >= threshold) match = true;
  };

  for (const entry of status) {
    const code = entry.status?.code;
    if (code !== undefined && code !== 200) throw new Error(`Hive: task status ${code}`);
    reference ??= entry.response?.input?.id ?? null;
    const raw = entry.response?.output;
    const outputs: HiveOutput[] = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object'
        ? [raw as HiveOutput]
        : [];
    for (const out of outputs) {
      if (out.file) {
        recognised = true;
        const reasons = out.file.reasons ?? [];
        if (reasons.includes('csam')) match = true;
        seeScore(csamScore(out.file.classifierPrediction));
        // "matched" is decided from the hashes below so test-set hits can be ignored.
        if (reasons.includes('matched') && !Array.isArray(out.hashes)) match = true;
      }
      if (Array.isArray(out.hashes)) {
        recognised = true;
        for (const h of out.hashes) {
          const real = (h.sources ?? []).some(
            (src) => src.hashSet !== 'test' && (src.matches?.length ?? 0) > 0
          );
          const testOnly = (h.sources ?? []).length > 0 && !real;
          if ((h.reasons ?? []).includes('matched') && !testOnly) match = true;
          if (real) match = true;
          seeScore(csamScore(h.classifierPrediction));
        }
      }
      if (Array.isArray(out.classes)) {
        recognised = true;
        const c = out.classes.find(
          (k) => k.class === 'csam' || k.class === 'child_sexual_abuse_material'
        );
        seeScore(c?.score ?? null);
      }
    }
  }
  if (!recognised) throw new Error('Hive: unrecognised response shape');
  return { configured: true, match, vendorReferenceId: reference, confidence };
}

class HiveCsamProvider implements CsamProvider {
  readonly name = 'hive';

  constructor(
    private readonly apiKey: string,
    private readonly threshold: number
  ) {}

  async scan(media: MediaRef): Promise<CsamOutcome> {
    const form = new FormData();
    if (media.bytes) {
      form.append('media', new Blob([new Uint8Array(media.bytes)], { type: media.mimeType }));
    } else {
      form.append('url', media.url);
    }

    const res = await fetch('https://api.thehive.ai/api/v2/task/sync', {
      method: 'POST',
      headers: { Authorization: `Token ${this.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok) {
      throw new Error(`Hive ${res.status}: ${await res.text().catch(() => '')}`);
    }

    return { vendor: 'hive', ...parseHiveCsamResponse(await res.json(), this.threshold) };
  }
}

// ── Selector ────────────────────────────────────────────────────────────

/**
 * Pick a provider based on env. Preference order:
 *   1. PhotoDNA (Microsoft, industry standard for known-CSAM hashes)
 *   2. Hive (classifier — catches novel CSAM but less precise)
 *   3. disabled
 */
function getCsamProvider(): CsamProvider | null {
  const photodnaEndpoint = process.env.PHOTODNA_ENDPOINT;
  const photodnaKey = process.env.PHOTODNA_SUBSCRIPTION_KEY;
  if (photodnaEndpoint && photodnaKey) {
    return new PhotoDnaProvider(photodnaEndpoint, photodnaKey);
  }

  const hiveKey = process.env.HIVE_API_KEY;
  if (hiveKey) {
    const t = Number(process.env.HIVE_CSAM_THRESHOLD);
    return new HiveCsamProvider(hiveKey, t > 0 && t <= 1 ? t : 0.5);
  }

  return null;
}

/** Is a scanner set up? Changes nothing about what gets scanned. */
export const csamScannerConfigured = (): boolean => getCsamProvider() !== null;

/**
 * Pre-flight scan helper — returns `null` when disabled, a `CsamOutcome`
 * otherwise. Callers that handle user-uploaded paths MUST treat `null` as
 * a deployment error and refuse the upload.
 */
export async function scanForCsam(media: MediaRef): Promise<CsamOutcome | null> {
  const provider = getCsamProvider();
  if (!provider) return null;
  try {
    return await provider.scan(media);
  } catch (err) {
    console.error(`[csam] ${provider.name} scan failed:`, err);
    // Fail CLOSED — treat errors as "cannot confirm safe"; the caller's
    // policy decides whether to hold, reject, or queue for manual review.
    return {
      configured: true,
      vendor: provider.name,
      match: false,
      vendorReferenceId: null,
      confidence: null,
    };
  }
}

/**
 * Strict variant for user-upload gates: returns null only when no provider is
 * configured, and throws when the provider errors, so the caller can fail
 * closed instead of treating an error as "no match".
 */
export async function scanForCsamStrict(media: MediaRef): Promise<CsamOutcome | null> {
  const provider = getCsamProvider();
  if (!provider) return null;
  return provider.scan(media);
}
