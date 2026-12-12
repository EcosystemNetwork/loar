import { describe, expect, it } from 'vitest';
import { universeApiRoutes } from './universe-api';
import { ROUTES, buildOpenApiDocument } from './universe-api.openapi';

const doc = buildOpenApiDocument();

function refs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => refs(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.push(v);
      else refs(v, out);
    }
  }
  return out;
}

describe('Universe API OpenAPI document', () => {
  it('describes every REST route, and nothing that is not one', () => {
    const served = universeApiRoutes.routes.map((r) => `${r.method.toLowerCase()} ${r.path}`);
    const described = ROUTES.map((r) => `${r.method} ${r.path}`);
    expect([...described].sort()).toEqual([...new Set(served)].sort());
  });

  it('is OpenAPI 3.1 with unique operation ids', () => {
    expect(doc.openapi).toBe('3.1.0');
    const ids = ROUTES.map((r) => r.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('resolves every $ref to a component', () => {
    const all = refs(doc);
    expect(all.length).toBeGreaterThan(10);
    for (const ref of all) {
      expect(ref, ref).toMatch(/^#\/components\/schemas\//);
      expect(doc.components.schemas, ref).toHaveProperty(ref.split('/').pop()!);
    }
    expect(JSON.stringify(doc)).not.toContain('$defs');
  });

  it('takes request bodies from the procedure schemas, minus path params', () => {
    const submit = doc.paths['/v1/universes/{id}/submissions'].post;
    const body = submit.requestBody.content['application/json'].schema;
    expect(body.properties.kind.enum).toEqual(['image', 'model', 'audio', 'entity']);
    expect(body.properties).not.toHaveProperty('universeId');
    expect(body.required).toEqual(expect.arrayContaining(['kind', 'title', 'rights']));

    const update = doc.paths['/v1/universes/{id}/webhooks/{webhookId}'].patch;
    const patch = update.requestBody.content['application/json'].schema;
    expect(patch.properties).not.toHaveProperty('webhookId');
    expect(patch.properties).toHaveProperty('rotateSecret');
  });

  it('every path parameter is declared', () => {
    for (const [path, ops] of Object.entries<any>(doc.paths)) {
      const names = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      for (const op of Object.values<any>(ops)) {
        const declared = (op.parameters ?? [])
          .filter((p: any) => p.in === 'path')
          .map((p: any) => p.name);
        expect(declared.sort(), path).toEqual([...names].sort());
      }
    }
  });

  it('describes uploads as a raw body and names the webhook events', () => {
    const upload = doc.paths['/v1/universes/{id}/uploads'].post;
    expect(upload.requestBody.content).toHaveProperty('application/octet-stream');
    expect(upload.parameters.find((p: any) => p.name === 'filename').required).toBe(true);
    expect(doc['x-webhook-events']).toContain('submission.reviewed');
  });

  it('component schemas carry their real fields', () => {
    const s = doc.components.schemas;
    expect(s.Manifest.properties.entities.items.$ref).toBe('#/components/schemas/ManifestEntity');
    expect(s.Submission.properties.status.enum).toContain('approved');
    expect(s.WebhookWithSecret.required).toContain('secret');
  });
});
