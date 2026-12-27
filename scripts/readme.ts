/**
 * Keeps README.md in step with the code.
 *
 *   pnpm docs:readme            Rewrite the counts, then report what is left to fix by hand
 *   pnpm docs:readme --check    Change nothing; exit 1 if anything is out of date (CI)
 *   pnpm docs:readme --report   Print markdown listing changes on this branch since the
 *                               last review that may need README edits (weekly job).
 *                               Prints nothing when there are none.
 *   pnpm docs:readme --reviewed Record that the README was reviewed up to origin/main
 *
 * Counts are rounded down ("150+ routes") so adding one route does not fail CI
 * or make every open branch conflict on the same README line.
 *
 * The review marker is separate from README's git history on purpose: a count
 * bump touches the file without anyone having reviewed the prose.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ALL_TOOLS } from '../apps/mcp/src/tools';
import { AUDIO_MODELS } from '../apps/server/src/services/audio-models/registry';
import { EDITING_MODELS } from '../apps/server/src/services/editing-models/registry';
import { IMAGE_MODELS } from '../apps/server/src/services/image-models/registry';
import { LLM_MODELS } from '../apps/server/src/services/llm-models/registry';
import { THREED_MODELS } from '../apps/server/src/services/threed-models/registry';
import { TRANSCRIPTION_MODELS } from '../apps/server/src/services/transcription-models/registry';
import { TTS_MODELS } from '../apps/server/src/services/tts-models/registry';
import { VIDEO_MODELS } from '../apps/server/src/services/video-models/registry';

const ROOT = path.resolve(__dirname, '..');
const README = path.join(ROOT, 'README.md');
const REVIEW_MARKER = /<!-- readme-reviewed: ([0-9a-f]{7,40}) -->/;

const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const matches = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1]);
const lines = (text: string) => text.split('\n').filter(Boolean);

// ── Facts read from the code ───────────────────────────────────────────

function webRoutes(): string[] {
  const tree = read('apps/web/src/routeTree.gen.ts');
  const block = tree.match(/interface FileRoutesByFullPath \{([\s\S]*?)\n\}/)?.[1] ?? '';
  return matches(block, /^ {2}'([^']+)'/gm).map(normalizeRoute);
}

function normalizeRoute(route: string): string {
  return route.replace(/\/$/, '') || '/';
}

function procedureCount(): number {
  return lines(git('ls-files', 'apps/server/src/routers'))
    .filter((f) => f.endsWith('.ts') && !/__tests__|\.test\./.test(f))
    .reduce(
      (n, f) => n + matches(read(f), /(?:^\s*|rocedure)\.(query|mutation|subscription)\(/gm).length,
      0
    );
}

/** Models that are switched on and shown to users. */
function liveModels(registry: object) {
  const models = Object.values(registry) as {
    provider: string;
    isEnabled: boolean;
    isVisibleToUsers?: boolean;
  }[];
  return models.filter((m) => m.isEnabled && m.isVisibleToUsers !== false);
}

const deployedContracts = (): Record<string, string> =>
  JSON.parse(read('deployments/sepolia.json')).contracts;

interface Count {
  noun: string;
  actual: number;
  /** Round down to a multiple of this and add "+". 1 means exact. */
  step: number;
}

function counts(): Count[] {
  const video = liveModels(VIDEO_MODELS);
  const image = liveModels(IMAGE_MODELS);
  const models = [
    ...video,
    ...image,
    ...[
      AUDIO_MODELS,
      EDITING_MODELS,
      LLM_MODELS,
      THREED_MODELS,
      TRANSCRIPTION_MODELS,
      TTS_MODELS,
    ].flatMap(liveModels),
  ];
  // ComfyUI is the creator's own GPU, not a provider.
  const providers = new Set(models.map((m) => m.provider).filter((p) => p !== 'comfyui'));
  return [
    { noun: 'video models', actual: video.length, step: 10 },
    { noun: 'image models', actual: image.length, step: 10 },
    { noun: 'models', actual: models.length, step: 10 },
    { noun: 'providers', actual: providers.size, step: 1 },
    { noun: 'contracts', actual: Object.keys(deployedContracts()).length, step: 1 },
    { noun: 'tools', actual: ALL_TOOLS.length, step: 10 },
    { noun: 'routes', actual: webRoutes().length, step: 10 },
    {
      noun: 'routers',
      actual: matches(read('apps/server/src/routers/index.ts'), /^ {2}(\w+): \w+Router,/gm).length,
      step: 10,
    },
    { noun: 'procedures', actual: procedureCount(), step: 100 },
    {
      noun: 'tables',
      actual: matches(read('apps/indexer/ponder.schema.ts'), /(onchainTable)\(/g).length,
      step: 1,
    },
    {
      noun: 'docs',
      actual: lines(git('ls-files', 'docs')).filter((f) => f.endsWith('.md')).length,
      step: 10,
    },
  ];
}

// ── Checks ─────────────────────────────────────────────────────────────

function applyCounts(readme: string): { text: string; problems: string[] } {
  const problems: string[] = [];
  let text = readme;
  for (const { noun, actual, step } of counts()) {
    if (actual === 0) {
      problems.push(`Counted 0 ${noun}: the source moved, so update scripts/readme.ts`);
      continue;
    }
    const want = step === 1 ? `${actual}` : `${Math.floor(actual / step) * step}+`;
    let found = false;
    // The trailing group keeps the ASCII diagram's right-hand border aligned.
    text = text.replace(
      new RegExp(`\\b(\\d+\\+?) ${noun}\\b( {2,}(?=│))?`, 'g'),
      (whole, have: string, pad?: string) => {
        found = true;
        if (have === want) return whole;
        problems.push(`"${have} ${noun}" should be "${want} ${noun}" (counted ${actual})`);
        const spaces = pad ? ' '.repeat(Math.max(1, pad.length + have.length - want.length)) : '';
        return `${want} ${noun}${spaces}`;
      }
    );
    if (!found) {
      problems.push(`No "<number> ${noun}" left in README: restore it or drop the rule`);
    }
  }
  return { text, problems };
}

function manualProblems(readme: string): string[] {
  const problems: string[] = [];

  const links = matches(readme, /\]\(([^)\s#]+)[^)]*\)/g).filter((l) => !/^[a-z]+:/i.test(l));
  for (const link of new Set(links)) {
    if (!existsSync(path.join(ROOT, link))) problems.push(`Broken link: ${link}`);
  }

  const routes = new Set(webRoutes());
  const section = readme.match(/^## Web App Routes[\s\S]*?(?=^## )/m)?.[0] ?? '';
  const documented = matches(section, /^\| `(\/[^`]*)`/gm);
  if (documented.length === 0) problems.push('No route tables found under "## Web App Routes"');
  for (const route of documented) {
    if (!routes.has(normalizeRoute(route))) problems.push(`Page does not exist: ${route}`);
  }

  for (const [name, address] of Object.entries(deployedContracts())) {
    const row = new RegExp(`^\\| \\*\\*${name}\\*\\* +\\| \`(0x[0-9a-fA-F]{40})\``, 'gm');
    for (const listed of matches(readme, row)) {
      if (listed.toLowerCase() !== address.toLowerCase()) {
        problems.push(`Wrong address for ${name}: ${listed} should be ${address}`);
      }
    }
  }

  const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>;
  const builtins = new Set(['install', 'exec', 'add', 'dlx', 'run', 'audit']);
  for (const cmd of new Set(matches(readme, /\bpnpm (?:run )?([a-z][\w:-]*)/g))) {
    if (!scripts[cmd] && !builtins.has(cmd)) problems.push(`No such script: pnpm ${cmd}`);
  }

  const targets = new Set(matches(read('Makefile'), /^([\w-]+):/gm));
  for (const target of new Set(matches(readme, /`make ([\w-]+)`/g))) {
    if (!targets.has(target)) problems.push(`No such target: make ${target}`);
  }

  for (const parent of ['apps', 'packages']) {
    const tracked = new Set(lines(git('ls-files', parent)).map((f) => f.split('/')[1]));
    for (const entry of readdirSync(path.join(ROOT, parent), { withFileTypes: true })) {
      if (!entry.isDirectory() || !tracked.has(entry.name)) continue;
      const dir = `${parent}/${entry.name}`;
      if (!readme.includes(`\`${dir}\``)) problems.push(`Not listed in README: \`${dir}\``);
    }
  }
  return problems;
}

// ── Weekly report: changes that need a human to judge ──────────────────

const AREAS: { title: string; section: string; test: RegExp }[] = [
  {
    title: 'Pages added, renamed or removed',
    section: 'Web App Routes, Honest Feature Status',
    test: /^[ADR].*\tapps\/web\/src\/routes\/.*\.tsx$/m,
  },
  {
    title: 'API routers added, renamed or removed',
    section: 'Honest Feature Status',
    test: /^[ADR].*\tapps\/server\/src\/routers\/(?!.*(?:__tests__|\.test\.)).*\.ts$/m,
  },
  {
    title: 'AI model registries',
    section: 'AI Models',
    test: /\tapps\/server\/src\/services\/[\w-]+-models\/registry\.ts$/m,
  },
  {
    title: 'Contracts, programs and deployed addresses',
    section: 'Smart Contracts, Multi-chain status',
    test: /\t(?:apps\/contracts\/src\/|apps\/programs\/programs\/|deployments\/)/m,
  },
  {
    title: 'Environment variables',
    section: 'How to Run Locally → Environment',
    test: /\t(?:.*\/)?\.env\.example$/m,
  },
  {
    title: 'Deploy and local setup',
    section: 'How to Run Locally, How to Deploy',
    test: /\t(?:\.github\/workflows\/deploy|netlify\.toml|(?:.*\/)?railway\.json|(?:.*\/)?Dockerfile|docker-compose|Makefile|setup\.sh)/m,
  },
];
const MAX_PER_AREA = 25;

function report(readme: string): string {
  const reviewed = readme.match(REVIEW_MARKER)?.[1];
  if (!reviewed) throw new Error('README.md has no "readme-reviewed" marker');

  // One entry per PR: first-parent, with each merge diffed against main.
  const log = git(
    'log',
    '--first-parent',
    '-m',
    '--name-status',
    '--format=%x00%h%x09%cs%x09%s%x09%b%x01',
    `${reviewed}..HEAD`
  );
  const commits = log
    .split('\0')
    .filter(Boolean)
    .map((chunk) => {
      const [head, files = ''] = chunk.split('\x01');
      const [sha, date, subject, body = ''] = head.split('\t');
      const pr = subject.match(/^Merge pull request #(\d+)/)?.[1];
      const title = pr ? `${lines(body)[0] ?? subject} (#${pr})` : subject;
      // Titles come from contributors: keep them from pinging people.
      return { label: `${date} ${sha} ${title.replace(/@/g, '@\u200b')}`, files };
    });

  const sections = AREAS.flatMap(({ title, section, test }) => {
    const hits = commits.filter((c) => test.test(c.files));
    if (hits.length === 0) return [];
    const shown = hits.slice(0, MAX_PER_AREA).map((c) => `- ${c.label}`);
    if (hits.length > MAX_PER_AREA) shown.push(`- …and ${hits.length - MAX_PER_AREA} older`);
    return [`### ${title}\n\nREADME: ${section}\n\n${shown.join('\n')}`];
  });
  if (sections.length === 0) return '';

  return [
    `These changes landed after the README was last reviewed (${reviewed}, ${git('log', '-1', '--format=%cs', reviewed)}) and may need README edits. A change can appear in more than one list.`,
    ...sections,
    '### When done\n\nEdit the README if needed, run `pnpm docs:readme --reviewed`, and merge the result. The weekly job passes again once nothing newer has landed.',
  ].join('\n\n');
}

// ── CLI ────────────────────────────────────────────────────────────────

function main() {
  const flag = process.argv[2];
  const readme = readFileSync(README, 'utf8');

  if (flag === '--report') {
    process.stdout.write(report(readme));
    return;
  }
  if (flag === '--reviewed') {
    if (!REVIEW_MARKER.test(readme)) throw new Error('README.md has no "readme-reviewed" marker');
    // The merge base, not HEAD: a branch commit may vanish if the PR is squashed.
    const sha = git('merge-base', 'HEAD', 'origin/main').slice(0, 12);
    writeFileSync(README, readme.replace(REVIEW_MARKER, `<!-- readme-reviewed: ${sha} -->`));
    console.log(`README marked as reviewed up to ${sha}.`);
    return;
  }
  if (flag && flag !== '--check') {
    console.error(`Unknown option: ${flag}`);
    process.exit(2);
  }

  const { text, problems } = applyCounts(readme);
  if (!flag && text !== readme) {
    writeFileSync(README, text);
    execFileSync('pnpm', ['exec', 'prettier', '--write', 'README.md'], { cwd: ROOT });
    console.log('Updated the counts in README.md.');
  }
  const open = [...(flag ? problems : applyCounts(text).problems), ...manualProblems(text)];
  if (open.length > 0) {
    console.error(`README.md is out of date:\n${open.map((p) => `  - ${p}`).join('\n')}`);
    if (flag) console.error('\nRun `pnpm docs:readme` to fix the counts; fix the rest by hand.');
    process.exit(1);
  }
  console.log('README.md matches the code.');
}

main();
