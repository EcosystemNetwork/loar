/**
 * MongoDB Atlas Embedding API (Voyage models).
 *
 * Auth is a model API key (`al-...`) created in Atlas. It only grants access to
 * embedding/reranking models; it is not a database connection string.
 * Docs: https://www.mongodb.com/docs/voyageai/api-and-clients/
 */

const ENDPOINT = 'https://ai.mongodb.com/v1/embeddings';
const MODEL = 'voyage-4-lite';
/** Small enough to keep Firestore rows light; must match across query + documents. */
const DIMENSIONS = 512;

export function mongoEmbeddingsConfigured(): boolean {
  return Boolean(process.env.MONGODB_MODEL_API_KEY);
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

  const body = (await res.json()) as { data: Array<{ index: number; embedding: number[] }> };
  if (body.data?.length !== texts.length) {
    throw new Error('MongoDB embeddings returned an unexpected number of vectors');
  }
  return [...body.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
}
