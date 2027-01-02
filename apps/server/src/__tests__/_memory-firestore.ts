/**
 * Minimal in-memory Firestore for router regression tests.
 *
 *   const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
 *   vi.mock('../lib/firebase', async () =>
 *     (await import('./_memory-firestore')).memoryFirebase(mem.store)
 *   );
 *
 * Documents live in `store` keyed by `collection/docId` (nested paths are
 * joined the same way). Supports doc get/set/update/create/delete, add,
 * equality `where` + `limit` queries, and serialized `runTransaction`, which
 * is enough to exercise read-check-write races in route handlers.
 */
type Data = Record<string, any>;

class AlreadyExists extends Error {
  code = 6;
}

export function memoryFirebase(store: Map<string, Data>) {
  let autoId = 0;
  let txChain: Promise<unknown> = Promise.resolve();

  const snap = (path: string, id: string) => {
    const data = store.get(path);
    return {
      id,
      exists: data !== undefined,
      ref: docRef(path),
      data: () => (data === undefined ? undefined : { ...data }),
      get: (k: string) => data?.[k],
    };
  };

  function docRef(path: string): any {
    const id = path.slice(path.lastIndexOf('/') + 1);
    return {
      id,
      path,
      get: async () => snap(path, id),
      set: async (d: Data, opts?: { merge?: boolean }) => {
        store.set(path, opts?.merge ? { ...(store.get(path) ?? {}), ...d } : { ...d });
      },
      update: async (d: Data) => {
        if (!store.has(path)) throw Object.assign(new Error(`No document ${path}`), { code: 5 });
        store.set(path, { ...store.get(path), ...d });
      },
      create: async (d: Data) => {
        if (store.has(path)) throw new AlreadyExists(`Document ${path} already exists`);
        store.set(path, { ...d });
      },
      delete: async () => {
        store.delete(path);
      },
      collection: (name: string) => collectionRef(`${path}/${name}`),
    };
  }

  function query(prefix: string, filters: Array<[string, string, unknown]>, max?: number): any {
    return {
      where: (f: string, op: string, v: unknown) => query(prefix, [...filters, [f, op, v]], max),
      orderBy: () => query(prefix, filters, max),
      select: () => query(prefix, filters, max),
      limit: (n: number) => query(prefix, filters, n),
      get: async () => {
        const docs = [...store.keys()]
          .filter((k) => k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/'))
          .filter((k) =>
            filters.every(([f, op, v]) => {
              const val = store.get(k)![f];
              if (op === '==') return val === v;
              if (op === 'in') return (v as unknown[]).includes(val);
              return true;
            })
          )
          .slice(0, max ?? Infinity)
          .map((k) => snap(k, k.slice(prefix.length + 1)));
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
  }

  function collectionRef(prefix: string): any {
    return {
      ...query(prefix, []),
      doc: (id?: string) => docRef(`${prefix}/${id ?? `auto-${++autoId}`}`),
      add: async (d: Data) => {
        const ref = docRef(`${prefix}/auto-${++autoId}`);
        await ref.set(d);
        return ref;
      },
    };
  }

  const db = {
    collection: (name: string) => collectionRef(name),
    getAll: (...refs: any[]) => Promise.all(refs.map((ref) => ref.get())),
    batch: () => {
      const writes: Array<() => Promise<void>> = [];
      return {
        set: (ref: any, d: Data) => void writes.push(() => ref.set(d)),
        update: (ref: any, d: Data) => void writes.push(() => ref.update(d)),
        commit: async () => {
          for (const write of writes) await write();
        },
      };
    },
    runTransaction: <T>(fn: (t: any) => Promise<T>): Promise<T> => {
      const run = txChain.then(async () => {
        const writes: Array<() => Promise<void>> = [];
        const t = {
          get: (ref: any) => ref.get(),
          set: (ref: any, d: Data, o?: any) => void writes.push(() => ref.set(d, o)),
          update: (ref: any, d: Data) => void writes.push(() => ref.update(d)),
          create: (ref: any, d: Data) => void writes.push(() => ref.create(d)),
          delete: (ref: any) => void writes.push(() => ref.delete()),
        };
        const out = await fn(t);
        for (const w of writes) await w();
        return out;
      });
      txChain = run.catch(() => undefined);
      return run;
    },
  };

  return { db, firebaseAvailable: true };
}
