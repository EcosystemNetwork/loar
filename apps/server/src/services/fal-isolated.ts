/**
 * Per-call fal.ai queue client.
 *
 * `@fal-ai/serverless-client` stores credentials in process-global state via
 * `fal.config({ credentials })`. Concurrent BYOK users overwrite each other
 * for the lifetime of `fal.subscribe`. This helper never touches that
 * singleton: every submit / status poll / result fetch carries the caller's
 * own `Authorization: Key …` header.
 */
import { NoKeyAvailableError } from './provider-keys/types';

const FAL_QUEUE_BASE = 'https://queue.fal.run';
const POLL_MS = 500;
const MAX_WAIT_MS = 10 * 60 * 1000;

export interface FalSubscribeOptions {
  input: unknown;
  logs?: boolean;
  onQueueUpdate?: (update: { status?: string; logs?: unknown }) => void;
}

export interface FalSubscribeResult {
  data: unknown;
  requestId: string;
}

function requireKey(apiKey: string | undefined, purpose: string): string {
  const key = apiKey?.trim();
  if (!key) {
    throw new NoKeyAvailableError(
      'fal',
      `No fal.ai API key available — add one at /settings/api-keys to use ${purpose}.`
    );
  }
  return key;
}

function authHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Key ${apiKey}`,
    Accept: 'application/json',
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
}

/**
 * Submit a queue job with the caller's key and wait for the result.
 * Credentials live only on this call's request headers.
 */
export async function falSubscribe(
  apiKey: string | undefined,
  endpoint: string,
  options: FalSubscribeOptions,
  purpose = 'this model'
): Promise<FalSubscribeResult> {
  const key = requireKey(apiKey, purpose);
  const headers = { ...authHeaders(key), 'Content-Type': 'application/json' };

  const submitRes = await fetch(`${FAL_QUEUE_BASE}/${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(options.input ?? {}),
  });
  const submitted = (await readJson(submitRes)) as {
    request_id?: string;
    status_url?: string | null;
    response_url?: string | null;
    error?: string;
  } | null;
  if (!submitRes.ok || !submitted?.request_id) {
    throw new Error(submitted?.error || `FAL submit failed (${submitRes.status}) for ${endpoint}`);
  }

  const requestId = submitted.request_id;
  const statusUrl =
    submitted.status_url || `${FAL_QUEUE_BASE}/${endpoint}/requests/${requestId}/status`;
  const responseUrl =
    submitted.response_url || `${FAL_QUEUE_BASE}/${endpoint}/requests/${requestId}`;
  const statusPoll = options.logs
    ? `${statusUrl}${statusUrl.includes('?') ? '&' : '?'}logs=1`
    : statusUrl;

  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error(`FAL request ${requestId} timed out`);
    }
    const statusRes = await fetch(statusPoll, { headers: authHeaders(key) });
    const statusBody = (await readJson(statusRes)) as {
      status?: string;
      error?: string;
    } | null;
    if (!statusRes.ok) {
      throw new Error(statusBody?.error || `FAL status failed (${statusRes.status})`);
    }
    const status = statusBody?.status;
    if (status === 'COMPLETED') {
      if (statusBody?.error) {
        throw new Error(statusBody.error);
      }
      break;
    }
    if (status !== 'IN_QUEUE' && status !== 'IN_PROGRESS') {
      throw new Error(statusBody?.error || `FAL request ${requestId} ended with status ${status}`);
    }
    await sleep(POLL_MS);
  }

  const resultRes = await fetch(responseUrl, { headers: authHeaders(key) });
  const data = await readJson(resultRes);
  if (!resultRes.ok) {
    const err =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : '';
    throw new Error(err || `FAL result failed (${resultRes.status})`);
  }
  return { data, requestId };
}
