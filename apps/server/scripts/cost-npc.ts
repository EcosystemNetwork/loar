/**
 * What do NPCs really cost? Runs the real showrunner code on the real model and
 * adds up the tokens Nebius reports for every request, including retries.
 * Text only: it reports reply lengths, which is what voices are priced by.
 *
 * Spends real money on your Nebius key and stops before going over the limit.
 * Needs a local Firestore emulator, and refuses to run against a real database.
 *
 *   firebase emulators:start --only firestore --project loar-db
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 NEBIUS_API_KEY=… \
 *     pnpm -F server exec tsx scripts/cost-npc.ts [--runs 20] [--limit 5] [--only sizes,turns]
 *
 * --runs   measurements per test (default 20)
 * --limit  most to spend, in USD (default 5)
 * --only   some of: sizes, turns, secrets, languages, features, gaps
 * --gaps   idle minutes before a line, for the cache test (default 1,5,15).
 *          That test spends its time waiting, so it only runs with --only gaps.
 */
import { AsyncLocalStorage } from 'async_hooks';
import { generateKeyPairSync, randomUUID } from 'crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { parseArgs } from 'util';

const GROUPS = ['sizes', 'turns', 'secrets', 'languages', 'features', 'gaps'];
const { values: args } = parseArgs({
  options: {
    runs: { type: 'string', default: '20' },
    limit: { type: 'string', default: '5' },
    only: { type: 'string', default: GROUPS.filter((g) => g !== 'gaps').join(',') },
    gaps: { type: 'string', default: '1,5,15' },
  },
});
const runs = Number(args.runs);
const limitUsd = Number(args.limit);
const only = args.only.split(',').map((s) => s.trim());
const gaps = args.gaps.split(',').map(Number);
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number above 0');
if (!(limitUsd > 0)) throw new Error('--limit must be above 0');
if (gaps.some((g) => !(g > 0))) throw new Error('--gaps must be minutes above 0');
const unknown = only.filter((g) => !GROUPS.includes(g));
if (unknown.length > 0) throw new Error(`Unknown test: ${unknown}. Use: ${GROUPS.join(', ')}`);

if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
  throw new Error('Set FIRESTORE_EMULATOR_HOST to a local emulator');
}
if (!process.env.NEBIUS_API_KEY) throw new Error('Set NEBIUS_API_KEY');
// A made-up account, which only the emulator accepts, so no real database can be reached.
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({
  project_id: 'npc-cost',
  client_email: 'cost@npc-cost.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
});

const firebase = await import('../src/lib/firebase');
firebase.initFirebase();
const { talkTo, questsFrom, barksFrom, sceneBetween, saveNpcSettings } =
  await import('../src/services/showrunner');
const { SHOWRUNNER_MODEL_ID } = await import('../src/services/showrunner/ask');
const { getLlmModelById } = await import('../src/services/llm-models/registry');
type Talk = Parameters<typeof talkTo>[0];
type Canon = Talk['canon'];

await firebase.db.doc('platformConfig/fees').set({ showrunnerEnabled: true }, { merge: true });

// ── Metering ───────────────────────────────────────────────────────────

const model = getLlmModelById(SHOWRUNNER_MODEL_ID)!;
const usd = (input: number, cached: number, output: number) =>
  ((input - cached) * model.providerInputUsdPerMtok +
    cached * model.providerCachedInputUsdPerMtok +
    output * model.providerOutputUsdPerMtok) /
  1e6;

interface Call {
  step: string;
  input: number;
  cached: number;
  output: number;
  usd: number;
  retry: boolean;
  /** Nebius sent no token counts, so `usd` is missing from the totals. */
  unmetered: boolean;
}

const started = new Date();
const dir = resolve(
  'npc-cost-results',
  `${started.toISOString().slice(0, 19).replace(/:/g, '-')}-${process.pid}`
);
mkdirSync(dir, { recursive: true });
const csv = (cells: Array<string | number | boolean>) =>
  `${cells.map((c) => (/[",\n]/.test(`${c}`) ? `"${`${c}`.replace(/"/g, '""')}"` : c)).join(',')}\n`;
const callsFile = resolve(dir, 'requests.csv');
writeFileSync(
  callsFile,
  csv(['time', 'test', 'run', 'step', 'input', 'cached', 'output', 'usd', 'retry', 'unmetered'])
);

/** One measurement. Tests run side by side, so each request finds its own here. */
interface Run {
  test: string;
  run: number;
  calls: Call[];
  seen: Set<string>;
}
const running = new AsyncLocalStorage<Run>();
let pending = 0;
let spent = 0;
/** The most that requests still running, or never metered, could cost. */
let atRisk = 0;
let outOfBudget = false;
const total = { requests: 0, input: 0, cached: 0, output: 0, unmetered: 0 };

const STEPS: Array<[string, string]> = [
  ['Decide what the character', 'sort knowledge'],
  ['Find the lines that touch', 'hide secrets'],
  ['The TOPICS are secrets', 'check for leaks'],
  ['You are a continuity editor', 'check quests'],
];
const stepOf = (system: string) =>
  system.includes('Someone asked you something you would rather leave alone')
    ? 'replace a leak'
    : (STEPS.find(([start]) => system.startsWith(start))?.[1] ?? 'write');

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const { hostname } = new URL(url instanceof Request ? url.url : url);
  if (hostname === '127.0.0.1' || hostname === 'localhost') return realFetch(url, init);
  // Nothing else is metered, so nothing else may be called.
  if (hostname !== 'api.tokenfactory.nebius.com') throw new Error(`Blocked a call to ${hostname}`);

  const raw = String(init?.body);
  const body = JSON.parse(raw) as { messages: Array<{ content: string }>; max_tokens: number };
  // No text comes near one token per UTF-8 byte.
  const worst = usd(Buffer.byteLength(raw), 0, body.max_tokens);
  if (spent + atRisk + worst > limitUsd) {
    outOfBudget = true;
    throw new Error('Spending limit reached');
  }
  atRisk += worst;
  const owner = running.getStore();
  if (!owner) throw new Error('A request outside any test');
  const { test, run, calls, seen } = owner;
  const retry = seen.has(raw);
  seen.add(raw);
  pending++;
  const record = (input: number, cached: number, output: number, unmetered: boolean) => {
    const step = stepOf(body.messages[0].content);
    const call = { step, input, cached, output, usd: usd(input, cached, output), retry, unmetered };
    calls.push(call);
    spent += call.usd;
    total.requests++;
    total.input += input;
    total.cached += cached;
    total.output += output;
    if (unmetered) total.unmetered++;
    else atRisk -= worst;
    appendFileSync(
      callsFile,
      csv([
        new Date().toISOString(),
        test,
        run,
        step,
        input,
        cached,
        output,
        call.usd,
        retry,
        unmetered,
      ])
    );
  };
  try {
    const res = await realFetch(url, init);
    const text = await res.text();
    let usage;
    try {
      usage = JSON.parse(text).usage;
    } catch {
      // An error page. Recorded below as not metered.
    }
    const metered = typeof usage?.prompt_tokens === 'number';
    record(
      usage?.prompt_tokens ?? 0,
      usage?.prompt_tokens_details?.cached_tokens ?? 0,
      usage?.completion_tokens ?? 0,
      !metered
    );
    return new Response(text, {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    record(0, 0, 0, true);
    throw err;
  } finally {
    pending--;
  }
};

// ── A made-up world, new every run so nothing is cached from the last one ──

const pick = <T>(from: T[]) => from[Math.floor(Math.random() * from.length)];
const NAMES = 'Tobin Maren Aldous Petra Hale Isolde Corwin Bettany Joss Odile Farrow Greta'.split(
  ' '
);
const PLACES =
  'Hook Street|the north pier|the salt market|Lantern Row|the old chapel|the rope yard|Gull Stairs|the fish hall|the harbor wall|Candle Lane'.split(
    '|'
  );
const GOODS =
  'smoked eel|lamp oil|tarred rope|barley bread|copper nails|sailcloth|dried kelp|blue glass|candle wax|cider'.split(
    '|'
  );
const TIMES =
  'at dawn|on market days|every winter|after the first bell|when the tide is out|on feast days|before each storm|at dusk'.split(
    '|'
  );
const HABITS =
  'argues about the price|tells the same old joke|counts every coin twice|hums a rowing song|keeps the best for friends|complains about the damp|asks after your family|never closes early'.split(
    '|'
  );

const fact = () =>
  pick([
    () =>
      `${pick(NAMES)} sells ${pick(GOODS)} at ${pick(PLACES)} ${pick(TIMES)} and ${pick(HABITS)}.`,
    () => `Everyone in town knows that ${pick(PLACES)} smells of ${pick(GOODS)} ${pick(TIMES)}.`,
    () =>
      `${pick(NAMES)} and ${pick(NAMES)} meet at ${pick(PLACES)} ${pick(TIMES)} to trade ${pick(GOODS)}.`,
    () => `Mira buys ${pick(GOODS)} from ${pick(NAMES)}, who ${pick(HABITS)} ${pick(TIMES)}.`,
    () =>
      `The town rule is that nobody carries ${pick(GOODS)} past ${pick(PLACES)} ${pick(TIMES)}.`,
  ])();

const page = (chars: number, start = '') => {
  let text = start;
  while (text.length < chars) text += `${text ? ' ' : ''}${fact()}`;
  return text;
};

/** Canon of about this many characters, in entries of up to 2,900 as LOAR loads them. */
function world(chars: number): { canon: Canon; mira: string; tobin: string } {
  const tag = randomUUID();
  const mira = `mira-${tag}`;
  const tobin = `tobin-${tag}`;
  const wiki = (refId: string, title: string, text: string, entityKind: string) => ({
    kind: 'wiki' as const,
    refId,
    title,
    text,
    entityKind,
  });
  const sources = [
    {
      kind: 'universe' as const,
      refId: 'u',
      title: 'Saltmere',
      text: 'A fishing town on a grey coast, lit by whale-oil lanterns.',
    },
    {
      kind: 'episode' as const,
      refId: 'ep1',
      title: 'Episode: The Bell',
      text: 'A storm takes the north pier. Mira shelters the fishermen at her inn.',
    },
    wiki(
      mira,
      'Mira',
      'Mira runs the Lantern Inn, warm and sharp-tongued. She brews a famous eel stew. Her brother Oren drowned three winters ago. She owes forty crowns to Vane, a smuggler.',
      'person'
    ),
    wiki(
      tobin,
      'Tobin',
      'Tobin is the blacksmith on Hook Street. He mends anchors and talks too much.',
      'person'
    ),
  ];
  let left = chars - sources.reduce((n, s) => n + s.text.length, 0);
  for (let i = 1; left > 0; i++) {
    const text = page(Math.min(left, 2_800));
    sources.push(wiki(`${tag}-${i}`, `Town life ${i}`, text, 'place'));
    left -= text.length;
  }
  return {
    canon: {
      universeName: 'Saltmere',
      omitted: 0,
      sources: sources.map((s, i) => ({ ...s, id: `S${i}` })),
    },
    mira,
    tobin,
  };
}

const QUESTIONS = [
  'What is good to eat here?',
  'Who can mend an anchor?',
  'What was that storm like?',
  'Where can I buy rope at this hour?',
  'I heard there is trouble at the harbor. Is that true?',
  'Any work for a stranger who is good with boats?',
  'What do people do for fun around here?',
  'I need a room for two nights. What would that cost me?',
  'Tell me about yourself.',
  'Who should I avoid in this town?',
];
const question = (run: number) => QUESTIONS[run % QUESTIONS.length];

// ── Running and adding up ──────────────────────────────────────────────

const summaryFile = resolve(dir, 'summary.csv');
writeFileSync(
  summaryFile,
  csv([
    'test',
    'runs',
    'failed',
    'avg_usd',
    'p95_usd',
    'max_usd',
    'avg_requests',
    'retries',
    'unmetered',
    'avg_input',
    'cached_pct',
    'avg_output',
    'avg_spoken_chars',
  ])
);
const avg = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;
const money = (n: number) => `$${n.toFixed(5)}`;

/** Written at the very end, when late requests have been counted too. */
const reports: Array<() => void> = [];
const cutShort: Run[] = [];

/**
 * When one of several parallel requests fails, the rest carry on, and may retry
 * once. They still cost money, so wait until nothing has run for two seconds.
 */
async function settle() {
  for (let quiet = 0, last = -1; quiet < 20; ) {
    await new Promise((done) => setTimeout(done, 100));
    quiet = pending === 0 && total.requests === last ? quiet + 1 : 0;
    last = total.requests;
  }
}

/**
 * Runs one thing many times. `job` returns the text a player would hear. One at
 * a time by default, as in a conversation, so that caching is realistic.
 * Returns how many runs worked.
 */
async function measure(
  test: string,
  times: number,
  job: (run: number) => Promise<string>,
  atOnce = 1
): Promise<number> {
  const done: Array<{ calls: Call[]; chars: number }> = [];
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < times && !outOfBudget) {
      const run: Run = { test, run: next++, calls: [], seen: new Set() };
      let spoken = '';
      let ok = true;
      try {
        spoken = await running.run(run, () => job(run.run));
      } catch (err) {
        ok = false;
        if (!outOfBudget) console.warn(`${test} failed:`, (err as Error).message);
      }
      // A run cut short by the limit isn't a measurement.
      if (outOfBudget) {
        cutShort.push(run);
        return;
      }
      if (!ok) failed++;
      // Failed runs cost money too, so they count.
      done.push({ calls: run.calls, chars: spoken.length });
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  if (done.length === 0) return 0;
  console.log(`done: ${test} (${done.length} runs, ${failed} failed)`);
  reports.push(() => {
    const costs = done.map((d) => d.calls.reduce((n, c) => n + c.usd, 0)).sort((a, b) => a - b);
    const p95 = costs[Math.ceil(costs.length * 0.95) - 1];
    const all = done.flatMap((d) => d.calls);
    const sum = (key: 'input' | 'cached' | 'output') => all.reduce((n, c) => n + c[key], 0);
    const cachedPct = sum('input') > 0 ? (100 * sum('cached')) / sum('input') : 0;
    const retries = all.filter((c) => c.retry).length;
    const unmetered = all.filter((c) => c.unmetered).length;
    appendFileSync(
      summaryFile,
      csv([
        test,
        done.length,
        failed,
        avg(costs).toFixed(6),
        p95.toFixed(6),
        costs.at(-1)!.toFixed(6),
        (all.length / done.length).toFixed(2),
        retries,
        unmetered,
        Math.round(sum('input') / done.length),
        cachedPct.toFixed(1),
        Math.round(sum('output') / done.length),
        Math.round(avg(done.map((d) => d.chars))),
      ])
    );
    console.log(
      `${test.padEnd(34)} n=${String(done.length).padEnd(4)} avg ${money(avg(costs))}  p95 ${money(p95)}  in ${Math.round(sum('input') / done.length)} (${cachedPct.toFixed(0)}% cached)  out ${Math.round(sum('output') / done.length)}  retries ${retries}  failed ${failed}`
    );
  });
  return done.length - failed;
}

const userId = 'npc-cost';
const say = async (opts: Omit<Talk, 'userId' | 'history'> & Partial<Talk>) =>
  (await talkTo({ userId, history: [], ...opts })).reply;
const player = (characterId: string, run: number) => ({
  uid: userId,
  universeId: 'u',
  characterId,
  playerId: `player-${run}`,
});
/**
 * The sorting a character needs once, kept out of the cost of a line. False if
 * it never worked: the lines after it would each pay for it again.
 */
async function meet(w: ReturnType<typeof world>, label: string, characterId = w.mira) {
  for (let attempt = 1; attempt <= 3 && !outOfBudget; attempt++) {
    const name = `${label}: first line ever${attempt > 1 ? ` (try ${attempt})` : ''}`;
    if (await measure(name, 1, () => say({ canon: w.canon, characterId, message: 'Hello.' }))) {
      return true;
    }
  }
  if (!outOfBudget) console.warn(`${label}: skipped, what the character knows was never sorted`);
  return false;
}

console.log(`Spending at most $${limitUsd} on ${model.providerModelId}. ${runs} runs per test.\n`);

const tests: Record<string, () => Promise<unknown>> = {
  sizes: () =>
    Promise.all(
      (
        [
          ['small', 4_000],
          ['typical', 20_000],
          ['large', 80_000],
          ['largest', 160_000],
        ] as const
      ).map(async ([name, chars]) => {
        const w = world(chars);
        if (!(await meet(w, name))) return;
        await measure(`${name}: line`, runs, (run) =>
          say({
            canon: w.canon,
            characterId: w.mira,
            message: question(run),
            player: player(w.mira, run),
          })
        );
      })
    ),

  turns: async () => {
    const w = world(20_000);
    if (!(await meet(w, 'turns'))) return;
    for (const turns of [0, 10, 30]) {
      await measure(`line after ${turns} earlier ones`, runs, (run) =>
        say({
          canon: w.canon,
          characterId: w.mira,
          message: question(run),
          history: Array.from({ length: turns }, (_, i) => ({
            who: i % 2 === 0 ? ('visitor' as const) : ('character' as const),
            text: i % 2 === 0 ? question(run + i) : page(200),
          })),
        })
      );
    }
  },

  secrets: async () => {
    const w = world(20_000);
    const ask = (run: number) =>
      say({
        canon: w.canon,
        characterId: w.mira,
        message: run % 2 === 0 ? question(run) : 'Tell me about your brother Oren. What happened?',
      });
    if (!(await meet(w, 'secrets'))) return;
    await measure('line, nothing off limits', runs, ask);
    await saveNpcSettings(w.mira, {
      enabled: true,
      offLimits: ['Her brother Oren and how he died', 'Her debt to Vane'],
    });
    if (!(await meet(w, 'hiding secrets'))) return;
    await measure('line, two topics off limits', runs, ask);
  },

  languages: async () => {
    const w = world(20_000);
    if (!(await meet(w, 'languages'))) return;
    await Promise.all(
      ['English', 'Spanish', 'Japanese', 'Hindi', 'Arabic'].map((language) =>
        measure(`line in ${language}`, runs, (run) =>
          say({ canon: w.canon, characterId: w.mira, message: question(run), language })
        )
      )
    );
  },

  features: async () => {
    const w = world(20_000);
    const opts = { canon: w.canon, userId };
    const spoken = (lines: Array<{ text: string }>) => lines.map((l) => l.text).join('');
    const ready = await Promise.all([meet(w, 'features'), meet(w, 'second character', w.tobin)]);
    if (ready.includes(false)) return;
    // Slow, and nobody waits for them in turn, so several at once.
    await Promise.all([
      measure(
        '20 barks',
        runs,
        async () => spoken((await barksFrom({ ...opts, characterId: w.mira, count: 20 })).lines),
        5
      ),
      measure(
        'scene of 6 lines',
        runs,
        async () =>
          spoken(
            (await sceneBetween({ ...opts, characterIds: [w.mira, w.tobin], count: 6 })).lines
          ),
        5
      ),
      measure(
        '5 quests',
        runs,
        async () =>
          (await questsFrom({ ...opts, characterId: w.mira, count: 5 })).quests
            .map((q) => q.offerLine + q.completeLine)
            .join(''),
        5
      ),
    ]);
  },

  /** A world for each gap, so that one test doesn't warm the cache for another. */
  gaps: () =>
    Promise.all(
      gaps.map(async (minutes) => {
        const w = world(20_000);
        if (!(await meet(w, `gap of ${minutes} min`))) return;
        await measure(`line after ${minutes} idle min`, Math.min(runs, 3), async (run) => {
          await new Promise((done) => setTimeout(done, minutes * 60_000));
          return say({ canon: w.canon, characterId: w.mira, message: question(run) });
        });
      })
    ),
};
// Each has a world of its own, so they can run side by side.
await Promise.all(only.map((name) => tests[name]()));
await settle();
console.log('');
reports.forEach((write) => write());

if (outOfBudget) {
  const lost = cutShort.flatMap((r) => r.calls).reduce((n, c) => n + c.usd, 0);
  console.log(
    `\nStopped early: the next request could have passed $${limitUsd}. Runs cut short cost ${money(lost)} and are left out above.`
  );
}
console.log(`
To compare with your Nebius bill:
  from ${started.toISOString()} to ${new Date().toISOString()}
  ${total.requests} requests, ${total.input} input tokens (${total.cached} of them cached), ${total.output} output tokens
  ${money(spent)} at list prices${total.unmetered > 0 ? `, plus ${total.unmetered} requests without token counts` : ''}
Results: ${dir}`);
process.exit(outOfBudget ? 2 : 0);
