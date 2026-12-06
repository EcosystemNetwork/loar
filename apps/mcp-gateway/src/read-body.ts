import type http from 'node:http';

export const DEFAULT_MAX_BODY_BYTES = 1_048_576;
export const DEFAULT_BODY_TIMEOUT_MS = 10_000;

/**
 * Buffer a request body with a hard size cap and a read timeout.
 * Unbounded buffering lets an unauthenticated caller pin a large allocation.
 */
export function readBody(
  req: http.IncomingMessage,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
  timeoutMs = DEFAULT_BODY_TIMEOUT_MS
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('request body timeout')), timeoutMs);
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > maxBytes) {
        fail(new Error(`request body exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => fail(err));
  });
}
