/** Text jobs through the real agent, with a stand-in for llama.cpp's server. */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeJob, runJob } from './gpu.js';
import { answerTexts, installText, textReady, type TextRequest } from './gpu-text.js';

const request = (content: string, json = true): TextRequest => ({
  messages: [{ role: 'user', content }],
  maxTokens: 50,
  temperature: 0.4,
  json,
});

/** Refuses the wrong key, answers with what it was asked, and says when it stops. */
const FAKE = `#!${process.execPath}
const http = require('node:http');
const fs = require('node:fs');
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
if (fs.readFileSync(arg('--model'), 'utf8') === 'broken') {
  console.error('failed to load model');
  process.exit(1);
}
fs.writeFileSync(arg('--model') + '.pid', String(process.pid));
http.createServer(async (req, res) => {
  if (req.url === '/health') return res.end('{}');
  if (req.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY) {
    res.statusCode = 401;
    return res.end('{}');
  }
  let body = '';
  for await (const c of req) body += c;
  const q = JSON.parse(body);
  if (q.messages[0].content === 'hang') return;
  const content = JSON.stringify({ heard: q.messages[0].content, format: q.response_format?.type, schema: q.response_format?.schema, think: q.chat_template_kwargs.enable_thinking });
  res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 9, completion_tokens: 3 } }));
}).listen(Number(arg('--port')), arg('--host'));
`;

let dir: string;
let server: string;
let model: string;
const before = process.env.LOAR_TEXT_DIR;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'loar-text-'));
  process.env.LOAR_TEXT_DIR = dir;
  server = join(dir, 'fake-server.cjs');
  model = join(dir, 'Qwen3.5-4B-Q4_K_M.gguf');
  writeFileSync(server, FAKE);
  chmodSync(server, 0o755);
  writeFileSync(model, 'weights');
});
afterEach(() => {
  if (before === undefined) delete process.env.LOAR_TEXT_DIR;
  else process.env.LOAR_TEXT_DIR = before;
  rmSync(dir, { recursive: true, force: true });
});
const running = () => {
  try {
    process.kill(Number(readFileSync(`${model}.pid`, 'utf8')), 0);
    return true;
  } catch {
    return false;
  }
};
const markReady = (over = {}) =>
  writeFileSync(
    join(dir, 'ready.json'),
    JSON.stringify({
      engine: 'b8209',
      model: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
      server,
      ...over,
    })
  );

// The stand-in is a script with a #! line, which Windows can't start.
describe.skipIf(process.platform === 'win32')('text on your own GPU', () => {
  it('answers in order, without thinking, and stops the server after', async () => {
    const seen: number[] = [];
    const answers = await answerTexts(
      { requests: [request('one'), request('two', false)] },
      { server, model, onAnswer: (n) => seen.push(n) }
    );
    expect(answers.map((a) => JSON.parse(a.text))).toEqual([
      { heard: 'one', format: 'json_object', think: false },
      { heard: 'two', think: false },
    ]);
    expect(answers[0]).toMatchObject({ promptTokens: 9, tokens: 3 });
    expect(seen).toEqual([1, 2]);
    expect(running()).toBe(false);
  });

  it('holds the answer to the shape LOAR asks for', async () => {
    const schema = { type: 'object', properties: { reply: { type: 'string' } } };
    const [answer] = await answerTexts(
      { requests: [{ ...request('one'), schemaJson: JSON.stringify(schema) }] },
      { server, model }
    );
    expect(JSON.parse(answer.text)).toMatchObject({ format: 'json_object', schema });
  });

  it('says why the server would not start', async () => {
    writeFileSync(model, 'broken');
    await expect(answerTexts({ requests: [request('x')] }, { server, model })).rejects.toThrow(
      /failed to load model/
    );
  });

  it('stops the server when the job is taken away', async () => {
    const stop = new AbortController();
    const run = answerTexts(
      { requests: [request('hang')] },
      { server, model, signal: stop.signal }
    );
    setTimeout(() => stop.abort(), 600);
    await expect(run).rejects.toThrow();
    expect(running()).toBe(false);
  });

  it('is offered only after a finished install of this version', () => {
    expect(textReady()).toBe(false);
    markReady();
    expect(textReady()).toBe(true);
    markReady({ engine: 'b1' });
    expect(textReady()).toBe(false);
  });

  it('keeps nothing that arrives damaged', async () => {
    markReady();
    const wrong = async (f: { name: string }) => {
      throw new Error(`${f.name} arrived damaged`);
    };
    await expect(installText(() => {}, { fetchFile: wrong })).rejects.toThrow(/damaged/);
    expect(textReady()).toBe(false);
    expect(existsSync(join(dir, 'ready.json'))).toBe(false);
  });

  it('runs a job from LOAR and uploads the answers', async () => {
    markReady();
    const hits: Array<{ key: string; type?: string; body: string }> = [];
    const http = createServer(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      hits.push({ key: `${req.method} ${req.url}`, type: req.headers['content-type'], body });
      res.setHeader('content-type', 'application/json');
      res.end('{}');
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
    const job = {
      id: 'own_13cb2bfe-1',
      leaseId: 'lease',
      workflow: 'qwen3.5-4b-q4',
      params: { requests: [request('hello')] },
      hasImage: false,
    };
    expect(describeJob(job)).toBe('text 13cb2bfe: qwen3.5-4b-q4, 1 to answer');
    try {
      const cfg = { agentId: 'a', token: 't', serverUrl: url };
      const never = new AbortController().signal;
      expect(await runJob(cfg, url, job, () => {}, never)).toBe('done');
    } finally {
      http.closeAllConnections();
      http.close();
    }
    expect(hits.map((h) => h.key)).toContain('POST /free'); // ComfyUI gives its memory back first
    const put = hits.find((h) => h.key === `PUT /api/gpu/jobs/${job.id}/result`)!;
    expect(put.type).toBe('application/json');
    expect(JSON.parse(JSON.parse(put.body).answers[0].text).heard).toBe('hello');
  });
});
