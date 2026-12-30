/**
 * PUT target for loar_get_upload_url.
 *
 * The body is the file itself. The grant is an HMAC, so the handler does
 * not fetch any URL. Content-Type and Content-Length must match the grant.
 */
import { randomBytes } from 'node:crypto';
import { assertUploadSafe, UploadBlockedError } from '../lib/upload-gate';
import { isOperatorUpload } from '../lib/operator-upload';
import { Hono } from 'hono';
import { hasScope } from '../lib/apiKeys';
import { verifyAuth } from '../lib/auth';
import { getCookie } from 'hono/cookie';
import {
  MCP_UPLOAD_TTL_SEC,
  assertUploadRequest,
  claimUploadGrant,
  magicMatchesContentType,
  releaseUploadGrant,
  signUploadGrant,
  type UploadGrant,
} from '../lib/mcp-upload-grant';
import { getStorageManager } from '../services/storage';

export const mcpUploadRoutes = new Hono();

mcpUploadRoutes.post('/mcp/upload-url', async (c) => {
  const user = await verifyAuth(c.req.raw.headers, getCookie(c, 'siwe-session'));
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  if (!hasScope(user.apiKeyPermissions, 'generation.create')) {
    return c.json({ error: 'API key lacks required permission: generation.create' }, 403);
  }
  const body = (await c.req.json().catch(() => null)) as {
    filename?: string;
    contentType?: string;
    sizeBytes?: number;
  } | null;
  if (!body?.contentType || typeof body.sizeBytes !== 'number') {
    return c.json({ error: 'contentType and sizeBytes are required' }, 400);
  }
  let checked: ReturnType<typeof assertUploadRequest>;
  try {
    checked = assertUploadRequest({
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      filename: body.filename,
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'invalid upload' }, 400);
  }
  let token: string;
  try {
    const grant: UploadGrant = {
      v: 1,
      jti: randomBytes(16).toString('hex'),
      uid: user.uid,
      filename: checked.filename,
      contentType: checked.contentType,
      maxBytes: checked.maxBytes,
      exp: Date.now() + MCP_UPLOAD_TTL_SEC * 1000,
      operatorOwned: isOperatorUpload(user),
    };
    token = signUploadGrant(grant);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'upload grants are not configured' },
      503
    );
  }
  const path = `/api/mcp/upload?grant=${encodeURIComponent(token)}`;
  const base = process.env.PUBLIC_API_URL?.replace(/\/$/, '');
  return c.json({
    uploadUrl: base ? `${base}${path}` : path,
    method: 'PUT',
    headers: { 'Content-Type': checked.contentType },
    contentType: checked.contentType,
    maxBytes: checked.maxBytes,
    expiresAt: new Date(Date.now() + MCP_UPLOAD_TTL_SEC * 1000).toISOString(),
  });
});

mcpUploadRoutes.put('/mcp/upload', async (c) => {
  const token = c.req.query('grant') ?? '';
  const grant = claimUploadGrant(token);
  if (!grant) return c.json({ error: 'invalid, expired, or already used upload grant' }, 401);
  const declared = (c.req.header('content-type') ?? '').toLowerCase().split(';')[0]?.trim();
  if (declared !== grant.contentType) {
    releaseUploadGrant(grant.jti);
    return c.json({ error: 'Content-Type does not match the grant' }, 400);
  }
  const lengthHeader = c.req.header('content-length');
  const length = lengthHeader ? Number(lengthHeader) : NaN;
  if (!Number.isFinite(length) || length < 1 || length > grant.maxBytes) {
    releaseUploadGrant(grant.jti);
    return c.json({ error: 'Content-Length is missing or over the granted size' }, 400);
  }
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (buf.length > grant.maxBytes) {
    releaseUploadGrant(grant.jti);
    return c.json({ error: 'upload exceeds the granted size' }, 413);
  }
  if (!magicMatchesContentType(buf, grant.contentType)) {
    releaseUploadGrant(grant.jti);
    return c.json({ error: 'file bytes do not match the declared content type' }, 400);
  }
  try {
    await assertUploadSafe({
      bytes: buf,
      declaredMime: grant.contentType,
      filename: grant.filename,
      uploaderUid: grant.uid,
      source: 'mcp-upload',
      operatorOwned: grant.operatorOwned === true,
    });
  } catch (err) {
    if (err instanceof UploadBlockedError) {
      // A blocked file burns the grant; only a scanner outage lets it retry.
      if (err.code === 'SCAN_UNAVAILABLE') releaseUploadGrant(grant.jti);
      return c.json({ error: err.message }, err.code === 'CSAM_BLOCKED' ? 422 : 503);
    }
    releaseUploadGrant(grant.jti);
    throw err;
  }
  try {
    const manifest = await getStorageManager().upload(
      buf,
      grant.filename,
      grant.contentType,
      grant.uid
    );
    const url = manifest.uploads.find((upload) => upload.url)?.url ?? null;
    return c.json({
      url,
      contentHash: manifest.contentHash,
      contentType: grant.contentType,
      size: buf.length,
    });
  } catch (err) {
    releaseUploadGrant(grant.jti);
    throw err;
  }
});
