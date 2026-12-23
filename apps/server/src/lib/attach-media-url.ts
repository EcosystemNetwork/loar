/**
 * Validate a client-supplied media URL before it is stored as an attachment.
 * Reuses the upload SSRF guard and the CSAM scan used by /api/upload.
 */
import { TRPCError } from '@trpc/server';
import { validateUploadUrl, safeFetch } from './url-validator';
import { assertUploadSafe, UploadBlockedError } from './upload-gate';

const MAX_ATTACH_SCAN_BYTES = 25 * 1024 * 1024;

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error('Attachment exceeds scan size limit');
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('Attachment exceeds scan size limit');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function assertAttachableMediaUrl(args: {
  url: string;
  mimeType?: string;
  uploaderUid: string;
}): Promise<void> {
  try {
    await validateUploadUrl(args.url);
  } catch (err) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: err instanceof Error ? err.message : 'Attachment URL is not allowed',
    });
  }

  let bytes: Buffer;
  try {
    const res = await safeFetch(args.url, { redirect: 'error' });
    if (!res.ok) {
      throw new Error(`Failed to fetch attachment: ${res.status}`);
    }
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_ATTACH_SCAN_BYTES) {
      throw new Error('Attachment exceeds scan size limit');
    }
    bytes = await readCapped(res, MAX_ATTACH_SCAN_BYTES);
  } catch (err) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: err instanceof Error ? err.message : 'Could not fetch attachment URL',
    });
  }

  try {
    await assertUploadSafe({
      bytes,
      declaredMime: args.mimeType,
      uploaderUid: args.uploaderUid,
      source: 'media.attach',
    });
  } catch (err) {
    if (err instanceof UploadBlockedError) {
      throw new TRPCError({ code: 'FORBIDDEN', message: err.message });
    }
    throw err;
  }
}
