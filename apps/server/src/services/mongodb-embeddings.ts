/**
 * MongoDB Atlas Embedding API (Voyage models).
 *
 * Auth is a model API key (`al-...`) created in Atlas. It only grants access to
 * embedding/reranking models; it is not a database connection string.
 * Docs: https://www.mongodb.com/docs/voyageai/api-and-clients/
 */

import { getPlatformConfig } from './platformConfig';

const ENDPOINT = 'https://ai.mongodb.com/v1/embeddings';
const MODEL = 'voyage-4-lite';
/** Small enough to keep Firestore rows light; must match across query + documents. */
const DIMENSIONS = 512;
const USD_PER_MILLION_TOKENS = 0.02;

/** Identifies the vector space; stored vectors from another one must be rebuilt. */
export const MONGO_EMBED_ID = `${MODEL}:${DIMENSIONS}`;

export function mongoEmbeddingsConfigured(): boolean {
  return Boolean(process.env.MONGODB_MODEL_API_KEY);
}

/**
 * The one switch for every MongoDB-backed feature: the admin toggle
 * (`mongodbAiEnabled` on /admin/ops) is on and a key is set. Off by default,
 * and off if the config can't be read.
 */
export async function mongoAiEnabled(): Promise<boolean> {
  if (!mongoEmbeddingsConfigured()) return false;
  return (await getPlatformConfig()).mongodbAiEnabled === true;
}

/** Embed texts in one request. Vectors come back in input order. */
export async function mongoEmbed(
  texts: string[],
  inputType: 'query' | 'document'
): Promise<number[][]> {
  const apiKey = process.env.MONGODB_MODEL_API_KEY;
  if (!apiKey) throw new Error('MONGODB_MODEL_API_KEY is required for MongoDB embeddings');
  if (texts.length === 0) return [];

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      input: texts,
      model: MODEL,
      input_type: inputType,
      output_dimension: DIMENSIONS,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`MongoDB embeddings failed (${res.status}): ${detail}`);
  }

  const body = (await res.json()) as {
    data: Array<{ index: number; embedding: number[] }>;
    usage?: { total_tokens?: number };
  };
  const tokens = body.usage?.total_tokens ?? 0;
  // Loaded on use, so features that only check the switch don't pull it in.
  void import('./cost-tracker')
    .then(({ recordProviderCost }) =>
      recordProviderCost({
        provider: 'mongodb',
        model: MODEL,
        kind: 'embedding',
        costUsd: (tokens / 1_000_000) * USD_PER_MILLION_TOKENS,
        inputTokens: tokens,
      })
    )
    .catch((err) => console.warn('[mongodb-embeddings] cost record failed:', err));
  if (body.data?.length !== texts.length) {
    throw new Error('MongoDB embeddings returned an unexpected number of vectors');
  }
  return [...body.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
}
