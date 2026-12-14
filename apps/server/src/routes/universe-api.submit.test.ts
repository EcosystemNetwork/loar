/**
 * POST /v1/universes/:id/submissions over REST, against the sandbox: the
 * Idempotency-Key header, metadata, and error reasons. This is the path a
 * tool like 3D Factoryline takes when it sends a passing fit check back.
 */
import { describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, Map<string, Record<string, unknown>>>());
const who = vi.hoisted(() => ({
  perms: ['universes.read', 'universes.submit'] as string[] | null,
}));

vi.mock('../lib/firebase', () => {
  let seq = 0;
  const col = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };
  const snap = (name: string, id: string) => {
    const data = col(name).get(id);
    return { id, exists: !!data, data: () => (data ? { ...data } : undefined) };
  };
  const docRef = (name: string, id: string): any => ({
    id,
    get: async () => snap(name, id),
    set: async (data: Record<string, unknown>) => void col(name).set(id, { ...data }),
    update: async (patch: Record<string, unknown>) =>
      void col(name).set(id, { ...col(name).get(id), ...patch }),
  });
  const query = (name: string, filters: Array<[string, unknown]>, max = Infinity): any => ({
    where: (field: string, _op: string, value: unknown) =>
      query(name, [...filters, [field, value]], max),
    limit: (n: number) => query(name, filters, n),
    get: async () => {
      const docs = [...col(name).entries()]
        .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
        .slice(0, max)
        .map(([id]) => snap(name, id));
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  return {
    firebaseAvailable: true,
    db: {
      collection: (name: string) => ({
        ...query(name, []),
        doc: (id?: string) => docRef(name, id ?? `auto-${++seq}`),
        add: async (data: Record<string, unknown>) => {
          const id = `auto-${++seq}`;
          col(name).set(id, { ...data });
          return docRef(name, id);
        },
      }),
    },
  };
});

const DEV = '0x5555555555555555555555555555555555555555';

vi.mock('../lib/context', () => ({
  createContext: async () => ({
    user: who.perms
      ? { uid: DEV, address: DEV, apiKeyId: 'k', apiKeyPermissions: who.perms }
      : null,
    clientIp: '127.0.0.1',
  }),
}));

const { universeApiRoutes } = await import('./universe-api');

const fitCheck = {
  pass: true,
  overlapPairs: 0,
  tries: 2,
  gearBone: 'mixamorig:LeftHand',
  gear: 'bow',
  renders: ['https://cdn.example/wren/front.png'],
  tool: '3D Factoryline',
};
const body = {
  kind: 'model',
  entityId: 'ent_sbx_courier',
  url: 'https://cdn.example/wren-equipped.glb',
  title: 'Courier fit-check GLB',
  rights: 'original',
  notes: 'Passed the fit check.',
  metadata: { fitCheck },
};

function post(payload: unknown, headers: Record<string, string> = {}) {
  return universeApiRoutes.request('/sandbox/submissions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
}

describe('POST /v1/universes/:id/submissions', () => {
  it('returns 201 with id, status and metadata', async () => {
    const res = await post(body);
    expect(res.status).toBe(201);
    expect(res.headers.get('Idempotent-Replayed')).toBeNull();
    const json = await res.json();
    expect(json).toMatchObject({
      id: expect.any(String),
      status: 'approved',
      metadata: { fitCheck },
    });
  });

  it('replays the first submission for the same Idempotency-Key', async () => {
    const key = 'sha256:' + 'a'.repeat(64);
    const first = await post(body, { 'Idempotency-Key': key });
    expect(first.status).toBe(201);
    const a = await first.json();

    const again = await post(body, { 'Idempotency-Key': key });
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await again.json()).toEqual(a);

    // Key order in the body does not matter.
    const { metadata, ...rest } = body;
    const reordered = await post({ metadata, ...rest }, { 'Idempotency-Key': key });
    expect(reordered.status).toBe(200);

    const mine = [...(store.get('universeApiSandboxSubmissions')?.values() ?? [])].filter(
      (d) => d.idempotencyKey === key
    );
    expect(mine).toHaveLength(1);
  });

  it('refuses a key reused for different work', async () => {
    const key = 'reuse-me';
    expect((await post(body, { 'Idempotency-Key': key })).status).toBe(201);
    const res = await post({ ...body, title: 'Something else' }, { 'Idempotency-Key': key });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatchObject({
      code: 'CONFLICT',
      reason: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  it('refuses a header that disagrees with body.idempotencyKey', async () => {
    const res = await post({ ...body, idempotencyKey: 'one' }, { 'Idempotency-Key': 'two' });
    expect(res.status).toBe(400);
  });

  it('names the reason for an unknown entity', async () => {
    const res = await post({ ...body, entityId: 'ent_nope' });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatchObject({
      code: 'NOT_FOUND',
      reason: 'ENTITY_NOT_FOUND',
    });
  });

  it('refuses a non-https url', async () => {
    const res = await post({ ...body, url: 'http://cdn.example/a.glb' });
    expect(res.status).toBe(400);
  });

  it('refuses non-https renders in fitCheck', async () => {
    const res = await post({
      ...body,
      metadata: { fitCheck: { ...fitCheck, renders: ['http://x.example/a.png'] } },
    });
    expect(res.status).toBe(400);
  });

  it('refuses metadata over 16KB', async () => {
    const res = await post({ ...body, metadata: { blob: 'x'.repeat(17 * 1024) } });
    expect(res.status).toBe(413);
    expect((await res.json()).error.reason).toBe('METADATA_TOO_LARGE');
  });

  it('names a missing scope', async () => {
    who.perms = ['universes.read'];
    try {
      const res = await post(body);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toMatchObject({
        code: 'FORBIDDEN',
        reason: 'MISSING_SCOPE',
      });
    } finally {
      who.perms = ['universes.read', 'universes.submit'];
    }
  });

  it('refuses anonymous callers', async () => {
    who.perms = null;
    try {
      expect((await post(body)).status).toBe(401);
    } finally {
      who.perms = ['universes.read', 'universes.submit'];
    }
  });
});
