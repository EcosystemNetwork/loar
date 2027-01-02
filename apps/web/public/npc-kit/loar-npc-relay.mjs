/**
 * LOAR NPC relay: the small server between your game and LOAR.
 *
 * A LOAR API key must never be inside a shipped game: players could take it out
 * and spend your credits. The game talks to this relay, and only the relay
 * holds the key. It answers for the characters you list and nothing else.
 *
 * Run it (Node 18+):
 *
 *   LOAR_API_KEY=loar_… LOAR_UNIVERSE=0x… LOAR_CHARACTERS=ent_a,ent_b \
 *     node loar-npc-relay.mjs
 *
 * and open http://localhost:8787 to talk to the first character. Or import
 * `createRelay` and mount it on any server that speaks Request/Response:
 *
 *   const relay = createRelay({
 *     apiKey, universe, characters: ['ent_a'],
 *     // Your own login check and game state. Return null to refuse.
 *     context: async (request) => {
 *       const player = await playerFrom(request);
 *       return player && { player: player.id, storyPoint: player.chapter,
 *                          situation: 'The player just returned her lute.' };
 *     },
 *     // What the character can do. They choose; your game carries it out.
 *     actions: [{ name: 'give_item', description: 'Hand over something they carry',
 *                 args: [{ name: 'item', options: ['lute', 'key'] }] }],
 *     onLine: async ({ player, action }) => {
 *       if (action?.name === 'give_item') await addToInventory(player, action.args);
 *     },
 *     // Quests they can hand out in conversation, once `context` returns a player.
 *     quests: { ent_a: [{ id: 'lute', title: 'The Missing Lute', summary: '…',
 *                         objectives: [{ description: 'Find the lute' }] }] },
 *   });
 *
 * When a player gets somewhere, tell LOAR from your server, never from the game:
 *
 *   const { quest, justEnded } = await relay.reportQuest({
 *     player: player.id, characterId: 'ent_a', questId: 'lute', progress: [1] });
 *   if (justEnded && quest.status === 'done') await payReward(player, quest);
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_BODY = 64_000;
/** A microphone recording of about a minute, as base64. */
const MAX_AUDIO_BODY = 1_400_000;
const MAX_HISTORY = 20;

/**
 * @param {object} options
 * @param {string} options.apiKey LOAR key with `universes.read` and `generation.audio`
 * @param {string} options.universe
 * @param {string[]} options.characters the only characters players may talk to
 * @param {string} [options.storyPoint] where in the story they are; default: the latest episode
 * @param {{modelId: string, voiceId: string}} [options.voice] default: the voice picked on LOAR
 * @param {string} [options.listenWith] speech-to-text model; default: the fastest your LOAR account can use
 * @param {object[] | Record<string, object[]>} [options.actions] what characters can do, for all of them or by id
 * @param {object[] | Record<string, object[]>} [options.quests] quests to hand out, for all of them or by id (up to 5 each)
 * @param {number} [options.suggestions] also suggest 1 to 4 things the player could say
 * @param {string} [options.language] default for players whose game sends none
 * @param {boolean} [options.speak] return audio too; default true
 * @param {string} [options.allowOrigin] web page origin allowed to call this
 * @param {number} [options.perPlayerPerMinute] default 6
 * @param {number} [options.perHour] all players together; default 250, below LOAR's own limit
 * @param {(request: Request) => Promise<null | {player?: string, storyPoint?: string, situation?: string}>} [options.context]
 * @param {string} [options.baseUrl]
 * @param {typeof fetch} [options.fetch]
 * @returns {((request: Request, ip?: string) => Promise<Response>) & {reportQuest: Function}}
 */
export function createRelay(options) {
  const {
    apiKey,
    universe,
    characters,
    storyPoint,
    voice,
    listenWith,
    actions,
    quests,
    suggestions,
    language,
    onLine,
    speak = true,
    allowOrigin,
    perPlayerPerMinute = 6,
    perHour = 250,
    context,
    baseUrl = 'https://api.loar.fun',
    fetch: fetchImpl = globalThis.fetch,
  } = options;
  if (!apiKey || !universe || !characters?.length) {
    throw new Error('The relay needs apiKey, universe and characters');
  }
  const base = `${baseUrl.replace(/\/+$/, '')}/v1/universes/${encodeURIComponent(universe)}`;
  const auth = { Authorization: `Bearer ${apiKey}` };
  const allowed = new Set(characters);
  const windows = new Map();

  function overLimit(key, max, ms) {
    const now = Date.now();
    if (windows.size > 10_000) {
      for (const [k, w] of windows) if (w.until <= now) windows.delete(k);
    }
    let w = windows.get(key);
    if (!w || w.until <= now) windows.set(key, (w = { count: 0, until: now + ms }));
    return ++w.count > max;
  }

  const cors = allowOrigin
    ? {
        'Access-Control-Allow-Origin': allowOrigin,
        'Access-Control-Allow-Headers': 'content-type, authorization',
        Vary: 'Origin',
      }
    : {};
  const json = (status, body) => Response.json(body, { status, headers: cors });
  const refuse = (status, error) => json(status, { error });

  /** Write down what a player said, for browsers that can't. */
  async function hear(request, ip, body) {
    const { audio, mimeType } = body ?? {};
    if (typeof audio !== 'string' || !audio || !/^audio\/[a-z0-9.+-]+$/.test(mimeType ?? '')) {
      return refuse(400, 'Send a recording');
    }
    const ctx = context ? await context(request) : {};
    if (!ctx) return refuse(401, 'Not signed in');
    // Counted apart from `talk`: a spoken line is one of each.
    if (overLimit(`hear:${ctx.player ?? ip}`, perPlayerPerMinute, 60_000)) {
      return refuse(429, 'Slow down');
    }
    if (overLimit('hear-all', perHour, 3_600_000)) return refuse(503, 'Busy, try again later');
    try {
      const res = await fetchImpl(`${base}/hear`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64: audio, mimeType, modelId: listenWith }),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) return json(200, { text: (await res.json()).text });
      console.error(`[loar-npc] LOAR answered ${res.status}:`, (await res.text()).slice(0, 500));
      return refuse(res.status === 429 ? 503 : 502, 'Could not listen');
    } catch (err) {
      console.error('[loar-npc] LOAR could not be reached:', err.message);
      return refuse(502, 'Could not listen');
    }
  }

  async function relay(request, ip = 'unknown') {
    const { pathname, searchParams } = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    if (request.method === 'GET' && pathname.endsWith('/character')) {
      // The model and clips, so a web game can load the body it is about to talk to.
      const id = searchParams.get('id') || characters[0];
      if (!allowed.has(id)) return refuse(404, 'Unknown character');
      if (overLimit(`load:${ip}`, 60, 60_000)) return refuse(429, 'Slow down');
      const res = await fetchImpl(`${base}/entities/${encodeURIComponent(id)}`, { headers: auth });
      if (!res.ok) return refuse(502, 'The character could not be loaded');
      const entity = await res.json();
      const model = entity.assets?.model;
      return json(200, {
        id,
        name: entity.name,
        modelUrl: model?.webGlbUrl ?? model?.glbUrl ?? null,
        animations: (model?.animations ?? []).map((a) => ({
          name: a.name,
          url: a.webUrl ?? a.url,
        })),
      });
    }

    const hearing = pathname.endsWith('/hear');
    if (request.method !== 'POST' || !(hearing || pathname.endsWith('/talk'))) {
      return refuse(404, 'Not found');
    }
    const raw = await request.text();
    if (raw.length > (hearing ? MAX_AUDIO_BODY : MAX_BODY)) return refuse(413, 'Too long');
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return refuse(400, 'Send JSON');
    }
    if (hearing) return hear(request, ip, body);
    const characterId = body?.characterId || characters[0];
    const message = typeof body?.message === 'string' ? body.message.trim().slice(0, 1000) : '';
    if (!allowed.has(characterId)) return refuse(404, 'Unknown character');
    // No message: the character speaks first.
    if (!message && body.greet !== true) return refuse(400, 'Say something');
    const history = (Array.isArray(body.history) ? body.history : [])
      .filter((l) => (l?.who === 'visitor' || l?.who === 'character') && typeof l.text === 'string')
      .slice(-MAX_HISTORY)
      .map((l) => ({ who: l.who, text: l.text.slice(0, 1500) }));

    // Story point and situation come from your server, never from the player:
    // a player could otherwise jump ahead in the story.
    const ctx = context ? await context(request) : {};
    if (!ctx) return refuse(401, 'Not signed in');
    if (overLimit(`player:${ctx.player ?? ip}`, perPlayerPerMinute, 60_000)) {
      return refuse(429, 'Slow down');
    }
    if (overLimit('all', perHour, 3_600_000)) return refuse(503, 'Busy, try again later');

    let res;
    try {
      res = await fetchImpl(`${base}/characters/${encodeURIComponent(characterId)}/dialogue`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: message || undefined,
          history,
          speak,
          // Asked for by the game: older ones expect MP3, and Cartesia's timed audio is WAV.
          timings: (speak && body.timings === true) || undefined,
          voice,
          storyPoint: ctx.storyPoint ?? storyPoint,
          situation: ctx.situation,
          // Only an id from your server: with one made up by the player, they
          // could read another player's relationship.
          playerId: ctx.player === undefined ? undefined : String(ctx.player).slice(0, 128),
          actions: ctx.actions ?? (Array.isArray(actions) ? actions : actions?.[characterId]),
          // Only a player LOAR can remember can take a quest.
          quests:
            ctx.player === undefined
              ? undefined
              : (ctx.quests ?? (Array.isArray(quests) ? quests : quests?.[characterId])),
          suggestions,
          language: ctx.language ?? spokenIn(body.language) ?? language,
        }),
        signal: AbortSignal.timeout(300_000),
      });
    } catch (err) {
      console.error('[loar-npc] LOAR could not be reached:', err.message);
      return refuse(502, 'No answer');
    }
    if (!res.ok) {
      // The reason is for you, not for players.
      console.error(`[loar-npc] LOAR answered ${res.status}:`, (await res.text()).slice(0, 500));
      return refuse(res.status === 429 ? 503 : 502, 'No answer');
    }
    const line = await res.json();
    if (line.audioError) console.warn('[loar-npc] no audio:', line.audioError);
    if (line.source && line.source !== 'ai') {
      console.warn(`[loar-npc] out of credits, answered from: ${line.source}`);
    }
    const answer = {
      reply: line.reply,
      mood: line.mood,
      action: line.action ?? null,
      suggestions: line.suggestions ?? [],
      trust: line.trust ?? null,
      quest: line.quest ?? null,
      // 'own_gpu' or 'written' when your credits have run out.
      source: line.source ?? 'ai',
    };
    if (onLine) {
      try {
        await onLine({ ...answer, player: ctx.player, characterId, message });
      } catch (err) {
        console.error('[loar-npc] onLine failed:', err);
        // The game must not carry out what your server didn't.
        answer.action = null;
      }
    }
    return json(200, { ...answer, audio: line.audio ?? null });
  }

  /**
   * How far a player is with a quest, for your server to call. `progress` is how
   * many of each objective are done in all. Resolves with `{ quest, justEnded, trust }`.
   */
  relay.reportQuest = async ({ player, characterId, questId, progress, failed }) => {
    const id = encodeURIComponent(String(player).slice(0, 128));
    const res = await fetchImpl(
      `${base}/characters/${encodeURIComponent(characterId)}/players/${id}/quests/${encodeURIComponent(questId)}`,
      {
        method: 'PATCH',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ progress, failed }),
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (!res.ok) {
      throw new Error(`LOAR answered ${res.status}: ${(await res.text()).slice(0, 500)}`);
    }
    return res.json();
  };
  return relay;
}

/** A language name or code the player's game sent, if it looks like one. */
const spokenIn = (value) =>
  typeof value === 'string' && /^[\p{L}\p{M}\d ()-]{2,40}$/u.test(value) ? value : undefined;

const PAGES = {
  '/': ['example.html', 'text/html; charset=utf-8'],
  '/loar-npc.js': ['loar-npc.js', 'text/javascript; charset=utf-8'],
};

/** Run as a program: the relay, plus the example page. */
export function serve(relay, port) {
  const here = dirname(fileURLToPath(import.meta.url));
  const server = createServer(async (req, res) => {
    try {
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && Object.hasOwn(PAGES, path)) {
        const [file, type] = PAGES[path];
        res.writeHead(200, { 'Content-Type': type }).end(await readFile(join(here, file)));
        return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_AUDIO_BODY) return void res.writeHead(413).end();
        chunks.push(chunk);
      }
      const answer = await relay(
        new Request(`http://relay${req.url}`, {
          method: req.method,
          headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'),
          body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
        }),
        // Behind a proxy this is the proxy: pass a `player` from `context` instead.
        req.socket.remoteAddress
      );
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
    } catch (err) {
      console.error('[loar-npc]', err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  return server.listen(port);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const [modelId, voiceId] = (env.LOAR_VOICE ?? '').split(/:(.*)/);
  const port = Number(env.PORT ?? 8787);
  try {
    serve(
      createRelay({
        apiKey: env.LOAR_API_KEY,
        universe: env.LOAR_UNIVERSE,
        characters: (env.LOAR_CHARACTERS ?? '').split(',').filter(Boolean),
        storyPoint: env.LOAR_STORY_POINT || undefined,
        voice: modelId && voiceId ? { modelId, voiceId } : undefined,
        listenWith: env.LOAR_LISTEN_WITH || undefined,
        speak: env.LOAR_SPEAK !== '0',
        suggestions: Number(env.LOAR_SUGGESTIONS) || undefined,
        language: env.LOAR_LANGUAGE || undefined,
        allowOrigin: env.ALLOW_ORIGIN || undefined,
        baseUrl: env.LOAR_API_URL || undefined,
      }),
      port
    );
    console.log(`LOAR NPC relay on http://localhost:${port}`);
  } catch (err) {
    console.error(`${err.message}. Set LOAR_API_KEY, LOAR_UNIVERSE and LOAR_CHARACTERS.`);
    process.exitCode = 1;
  }
}
