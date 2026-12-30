/**
 * /docs page: step-by-step user tutorials (from lib/tutorials.ts, with
 * screenshots in public/docs/tutorials/) followed by the developer
 * documentation. A single long page of collapsible sections (overview,
 * architecture, frontend, backend, ...) built from the small
 * Section / Code / CodeBlock / Table helpers below.
 */
import { pageHead } from '@/lib/page-head';
import { createFileRoute, Link } from '@tanstack/react-router';

import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Globe,
  Server,
  Layers,
  Shield,
  Cpu,
  Box,
  GitBranch,
  Upload,
  Key,
  Network,
  LogIn,
  CirclePlay,
  BookOpen,
  KeyRound,
  Sparkles,
  UserPlus,
  Coins,
  Store,
  Activity,
  ArrowUpRight,
  Bot,
  Gamepad2,
  MessagesSquare,
} from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { TUTORIALS, tutorialShotUrl, type Tutorial } from '@/lib/tutorials';

export const Route = createFileRoute('/docs')({
  head: () =>
    pageHead(
      'Docs and tutorials',
      'Learn how to make universes, characters, images and video on LOAR.'
    ),
  component: DocsPage,
});

function Section({
  id,
  title,
  icon: Icon,
  children,
  defaultOpen = false,
}: {
  id: string;
  title: string;
  icon: React.ElementType;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLElement>(null);

  // Side-nav links are plain #hash anchors; sections start collapsed, so open
  // the targeted one and scroll to it once its body has rendered.
  useEffect(() => {
    const openIfTargeted = () => {
      if (window.location.hash.slice(1) !== id) return;
      setOpen(true);
      requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'start' }));
    };
    openIfTargeted();
    window.addEventListener('hashchange', openIfTargeted);
    return () => window.removeEventListener('hashchange', openIfTargeted);
  }, [id]);

  return (
    <section
      ref={ref}
      id={id}
      className="border border-border rounded-lg overflow-hidden scroll-mt-20"
    >
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-3 px-6 py-4 bg-card hover:bg-card/80 transition-colors text-left"
      >
        <Icon className="h-5 w-5 text-primary shrink-0" />
        <h2 className="text-lg font-semibold flex-1">{title}</h2>
        {open ? (
          <ChevronDown className="h-4 w-4 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-4 w-4 text-muted-foreground" />
        )}
      </button>
      {open && (
        <div className="px-6 py-5 space-y-4 text-sm leading-relaxed text-muted-foreground">
          {children}
        </div>
      )}
    </section>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="bg-muted px-1.5 py-0.5 rounded text-xs font-mono text-foreground">
      {children}
    </code>
  );
}

function CodeBlock({ children, title }: { children: string; title?: string }) {
  return (
    <div className="rounded-md border border-border overflow-hidden">
      {title && (
        <div className="bg-muted/50 px-4 py-2 border-b border-border text-xs font-mono text-muted-foreground">
          {title}
        </div>
      )}
      <pre className="bg-muted/30 p-4 overflow-x-auto text-xs font-mono leading-relaxed">
        <code>{children}</code>
      </pre>
    </div>
  );
}

function Table({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-xs">
        <thead>
          <tr className="bg-muted/50">
            {headers.map((h) => (
              <th
                key={h}
                className="text-left px-4 py-2 font-semibold text-foreground border-b border-border"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border last:border-0 hover:bg-muted/20">
              {row.map((cell, j) => (
                <td key={j} className="px-4 py-2 font-mono">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TUTORIAL_ICONS: Record<string, React.ElementType> = {
  'tutorial-sign-in': LogIn,
  'tutorial-watch': CirclePlay,
  'tutorial-wiki': BookOpen,
  'tutorial-provider-keys': KeyRound,
  'tutorial-create-media': Sparkles,
  'tutorial-create-world': UserPlus,
  'tutorial-create-universe': Globe,
  'tutorial-talk-to-characters': MessagesSquare,
  'tutorial-npc-setup': Bot,
  'tutorial-npc-game': Gamepad2,
  'tutorial-upload': Upload,
  'tutorial-credits': Coins,
  'tutorial-market': Store,
  'tutorial-status': Activity,
};

function TutorialBody({ tutorial }: { tutorial: Tutorial }) {
  return (
    <>
      <p className="text-foreground/90">{tutorial.summary}</p>
      <ol className="space-y-6">
        {tutorial.steps.map((step, i) => (
          <li key={i} className="flex gap-4">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
              {i + 1}
            </span>
            <div className="min-w-0 flex-1 space-y-3">
              <p>{step.text}</p>
              {step.shot && (
                <a
                  href={tutorialShotUrl(step.shot)}
                  target="_blank"
                  rel="noreferrer"
                  className="block overflow-hidden rounded-md border border-border hover:border-primary/50 transition-colors"
                >
                  <img
                    src={tutorialShotUrl(step.shot)}
                    alt={step.alt ?? ''}
                    width={1280}
                    height={800}
                    loading="lazy"
                    decoding="async"
                    className="h-auto w-full"
                  />
                </a>
              )}
            </div>
          </li>
        ))}
      </ol>
      {tutorial.tip && (
        <p className="rounded-md border border-primary/30 bg-primary/5 px-4 py-3 text-foreground/90">
          <strong className="text-primary">Tip:</strong> {tutorial.tip}
        </p>
      )}
      <Link
        to={tutorial.start}
        className="inline-flex items-center gap-1 text-primary hover:underline"
      >
        Try it now <ArrowUpRight className="h-3.5 w-3.5" />
      </Link>
    </>
  );
}

function NavAnchor({ id, label }: { id: string; label: string }) {
  return (
    <a
      href={`#${id}`}
      onClick={() => {
        // Re-clicking the current hash fires no hashchange; re-dispatch so
        // the section still opens and scrolls into view.
        if (window.location.hash === `#${id}`) {
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        }
      }}
      className="block px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-md transition-colors"
    >
      {label}
    </a>
  );
}

const UNIVERSE_API_DOC = 'https://github.com/EcosystemNetwork/loar/blob/main/docs/universe-api.md';

const NPC_KIT = [
  ['loar-npc-relay.mjs', 'Your server. Node 18+, no dependencies'],
  ['loar-npc.js', 'A web game. Has a helper for three.js mouths'],
  ['LoarNpc.cs', 'A character in Unity, next to an AudioSource'],
  ['loar_npc.gd', 'A node under the character in Godot 4'],
  ['example.html', 'Next to the relay: a page to talk to the character'],
] as const;

const NAV_ITEMS = [
  { id: 'overview', label: 'Overview' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'frontend', label: 'Frontend (Web)' },
  { id: 'backend', label: 'Backend (Server)' },
  { id: 'storage', label: 'Storage Layer' },
  { id: 'auth', label: 'Authentication' },
  { id: 'ai', label: 'AI Services' },
  { id: 'npcs', label: 'Game NPCs' },
  { id: 'api', label: 'API Reference' },
  { id: 'env', label: 'Environment Variables' },
  { id: 'deployment', label: 'Deployment' },
];

function DocsPage() {
  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto px-4 py-8 flex gap-8">
        {/* Sidebar Navigation */}
        <aside className="hidden lg:block w-56 shrink-0">
          <nav className="sticky top-24 space-y-1">
            <p className="text-xs font-semibold uppercase text-muted-foreground mb-3 tracking-wider">
              Tutorials
            </p>
            {TUTORIALS.map((t) => (
              <NavAnchor key={t.id} id={t.id} label={t.title} />
            ))}
            <p className="text-xs font-semibold uppercase text-muted-foreground mt-6 mb-3 tracking-wider">
              Documentation
            </p>
            {NAV_ITEMS.map((item) => (
              <NavAnchor key={item.id} id={item.id} label={item.label} />
            ))}
          </nav>
        </aside>

        {/* Main Content */}
        <main className="flex-1 min-w-0 max-w-4xl space-y-4">
          <div className="mb-8">
            <h1 className="text-3xl font-bold mb-2">LOAR Documentation</h1>
            <p className="text-muted-foreground">
              Step-by-step tutorials for using LOAR, the AI cinematic universe studio, followed by
              the complete technical documentation.
            </p>
          </div>

          {/* Tutorials */}
          <h2 id="tutorials" className="text-xl font-semibold scroll-mt-20">
            Tutorials
          </h2>
          <div className="grid sm:grid-cols-2 gap-3">
            {TUTORIALS.map((t) => {
              const Icon = TUTORIAL_ICONS[t.id] ?? BookOpen;
              return (
                <a
                  key={t.id}
                  href={`#${t.id}`}
                  onClick={() => {
                    if (window.location.hash === `#${t.id}`) {
                      window.dispatchEvent(new HashChangeEvent('hashchange'));
                    }
                  }}
                  className="flex gap-3 rounded-md border border-border bg-card/50 p-3 hover:border-primary/50 transition-colors"
                >
                  <Icon className="h-5 w-5 shrink-0 text-primary mt-0.5" />
                  <span>
                    <span className="block text-sm font-medium text-foreground">{t.title}</span>
                    <span className="block text-xs text-muted-foreground mt-0.5">{t.summary}</span>
                  </span>
                </a>
              );
            })}
          </div>
          {TUTORIALS.map((t) => (
            <Section key={t.id} id={t.id} title={t.title} icon={TUTORIAL_ICONS[t.id] ?? BookOpen}>
              <TutorialBody tutorial={t} />
            </Section>
          ))}

          <h2 className="text-xl font-semibold pt-8">Technical documentation</h2>

          {/* Overview */}
          <Section id="overview" title="Overview" icon={Globe} defaultOpen>
            <p>
              <strong className="text-foreground">LOAR</strong> is a studio for story worlds. It
              combines AI image, video, voice and 3D generation with a shared wiki, so a team can
              build a world and make episodes in it.
            </p>
            <p>
              Users create <strong className="text-foreground">Cinematic Universes</strong> &mdash;
              story worlds with their own characters, places, lore and branching scenes.
            </p>
            <div className="grid sm:grid-cols-2 gap-3 mt-2">
              {[
                ['Cinematic Universes', 'Story worlds with branching storylines'],
                ['AI Generation', 'Text-to-image and text-to-video via FAL, Veo3, Kling, and more'],
                ['Canon', 'The owner and team vote on what counts as official story'],
                ['Storage', 'Multi-provider (Pinata, Lighthouse, Firebase) with fallback'],
                ['Wiki', 'Characters, places, factions and lore, linked to scenes'],
                ['API and MCP', 'Use a universe from games, tools and AI agents'],
              ].map(([title, desc]) => (
                <div key={title} className="border border-border rounded-md p-3 bg-card/50">
                  <p className="text-foreground font-medium text-sm">{title}</p>
                  <p className="text-xs mt-1">{desc}</p>
                </div>
              ))}
            </div>
          </Section>

          {/* Architecture */}
          <Section id="architecture" title="Architecture" icon={Layers}>
            <p>
              LOAR is a <strong className="text-foreground">Turborepo monorepo</strong> using{' '}
              <Code>pnpm@9.15.0</Code> workspaces. The main apps are:
            </p>
            <CodeBlock title="Monorepo Structure">{`loar/
├── apps/
│   ├── web/          # React 18 + Vite frontend
│   ├── server/       # Hono + tRPC backend API
│   ├── mcp/          # MCP server for AI agents
│   ├── mcp-gateway/  # Sign-in for hosted MCP
│   └── cli/          # Command-line tool
├── packages/         # Shared types and SDKs
├── turbo.json        # Task orchestration
├── .env              # Centralized environment variables
└── docker-compose.yml`}</CodeBlock>

            <h3 className="text-foreground font-semibold mt-4">Data Flow</h3>
            <CodeBlock>{`User (Browser)
  │
  └─► Frontend (React)
        │
        └─► tRPC Client ──────────► Server (Hono + tRPC)
                                       │
                                       ├─► Firestore (data)
                                       ├─► FAL / Gemini / OpenAI (AI)
                                       └─► Storage Manager
                                             ├─► Pinata (IPFS)
                                             ├─► Lighthouse (Filecoin)
                                             └─► Firebase Storage`}</CodeBlock>

            <h3 className="text-foreground font-semibold mt-4">Tech Stack</h3>
            <Table
              headers={['Layer', 'Technology']}
              rows={[
                ['Frontend', 'React 18, Vite 6, TailwindCSS v4, TanStack Router/Query'],
                ['Backend', 'Hono, tRPC, Firebase Admin, Node.js 20'],
                ['Storage', 'Pinata (IPFS), Lighthouse (Filecoin), Firebase Storage'],
                ['AI', 'FAL (Flux, Veo3, Kling, Wan25, Sora), Google Gemini, OpenAI'],
                ['Auth', 'Email code, phone and password, or Google, with JWT sessions'],
                ['Database', 'Firebase Firestore'],
                ['Infra', 'Docker, Turborepo, pnpm workspaces'],
              ]}
            />
          </Section>

          {/* Frontend */}
          <Section id="frontend" title="Frontend (apps/web)" icon={Globe}>
            <p>
              The frontend is a single-page app built with{' '}
              <strong className="text-foreground">React 18</strong> and
              <strong className="text-foreground"> Vite 6</strong>, using file-based routing via
              TanStack Router.
            </p>

            <h3 className="text-foreground font-semibold mt-4">Routes</h3>
            <Table
              headers={['Path', 'Component', 'Description']}
              rows={[
                ['/', 'HomeComponent', 'Landing page with universe explorer and activity feed'],
                [
                  '/login',
                  'LoginPage',
                  'Sign-in with an email code, phone and password, or Google',
                ],
                [
                  '/dashboard',
                  'Dashboard',
                  'User dashboard with universes list and AI media generation',
                ],
                ['/cinematicUniverseCreate', 'CreateUniverse', 'Universe creation form'],
                ['/universe/:id', 'UniverseView', 'Universe detail with timeline and scenes'],
                [
                  '/event/:universe/:event',
                  'EventViewer',
                  'Individual narrative event/node viewer',
                ],
                [
                  '/story/:universeId',
                  'StoryPage',
                  'Talk to characters, branch the story, and NPC settings for the team',
                ],
                ['/market', 'Market', "Marketplace for creators' work"],
                ['/docs', 'DocsPage', 'This documentation page'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">Key Components</h3>
            <Table
              headers={['Component', 'Purpose']}
              rows={[
                [
                  'DirectUpload',
                  'Drag-and-drop file upload (multipart, bypasses tRPC for large files)',
                ],
                ['EventCreationSidebar', 'Timeline event creation with narrative options'],
                ['FlowCreationPanel', 'Visual flow editor using ReactFlow for narrative sequences'],
                ['SceneEditor / SceneBuilder', 'Visual scene composition and editing tools'],
                ['GenerativeMedia', 'AI image/video generation UI with model selection'],
                ['WalletConnectButton', 'Sign-in button and account menu'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">Custom Hooks</h3>
            <Table
              headers={['Hook', 'Purpose']}
              rows={[
                [
                  'useCharacterGeneration',
                  'AI image generation for characters (Flux, Nano Banana models)',
                ],
                [
                  'useVideoGeneration',
                  'Video generation via FAL (Veo3, Kling, Wan25, Sora, RunwayGen3)',
                ],
                ['useSaveScene', 'Saves a scene to a universe timeline'],
                ['useUniverseGraph', 'Loads the scenes of a universe'],
                ['useUploadQueue', 'Async file upload queuing and status polling'],
                ['useTimeline', 'Timeline state management for narrative flows'],
                ['useSegments', 'Scene segment management'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">State Management</h3>
            <ul className="list-disc list-inside space-y-1">
              <li>
                <strong className="text-foreground">Server state:</strong> TanStack Query via tRPC
                client &mdash; auto-caching, invalidation, optimistic updates
              </li>
              <li>
                <strong className="text-foreground">Auth state:</strong>{' '}
                <Code>useWalletAuth()</Code> hook backed by a session cookie
              </li>
            </ul>
          </Section>

          {/* Backend */}
          <Section id="backend" title="Backend (apps/server)" icon={Server}>
            <p>
              The server is a <strong className="text-foreground">Hono</strong> HTTP framework with{' '}
              <strong className="text-foreground">tRPC</strong> for type-safe RPC, running on
              Node.js 20.
            </p>

            <h3 className="text-foreground font-semibold mt-4">HTTP Endpoints</h3>
            <Table
              headers={['Method', 'Path', 'Description']}
              rows={[
                ['GET', '/', 'Status endpoint'],
                ['GET', '/health', 'Health check'],
                [
                  'POST',
                  '/api/upload',
                  'Direct multipart file upload (up to 200MB, auth required)',
                ],
                ['ALL', '/trpc/*', 'tRPC router (all procedures)'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">tRPC Routers</h3>

            <h4 className="text-foreground font-medium mt-3">universes</h4>
            <Table
              headers={['Procedure', 'Type', 'Description']}
              rows={[
                ['createForFun', 'mutation', 'Create a universe'],
                ['get', 'query', 'Fetch universe by ID'],
                ['getAll', 'query', 'List all universes'],
                ['getByCreator', 'query', 'Filter universes by creator account'],
              ]}
            />

            <h4 className="text-foreground font-medium mt-3">fal (AI Generation)</h4>
            <Table
              headers={['Procedure', 'Type', 'Description']}
              rows={[
                ['generateImage', 'mutation', 'Text-to-image (Flux, Nano Banana models)'],
                ['imageToImage', 'mutation', 'Image-to-image editing/composition'],
                [
                  'generateVideo',
                  'mutation',
                  'Text/image-to-video (Veo3, Kling, Wan25, Sora, RunwayGen3)',
                ],
                ['veo3ImageToVideo', 'mutation', 'Veo3-specific image-to-video wrapper'],
              ]}
            />

            <h4 className="text-foreground font-medium mt-3">storage</h4>
            <Table
              headers={['Procedure', 'Type', 'Description']}
              rows={[
                ['upload', 'mutation', 'Upload from URL, returns manifest with content hash'],
                ['uploadDirect', 'mutation', 'Base64 upload via tRPC'],
                ['resolve', 'query', 'Resolve contentHash to best available URL'],
                ['getManifest', 'query', 'Get full storage manifest for a content hash'],
                ['uploadAsync', 'mutation', 'Enqueue async upload, returns jobId'],
                ['uploadStatus', 'query', 'Poll async upload job status'],
                ['activeUploads', 'query', "List user's active upload jobs"],
                ['recentUploads', 'query', "List user's recent upload history"],
              ]}
            />

            <h4 className="text-foreground font-medium mt-3">wiki</h4>
            <Table
              headers={['Procedure', 'Type', 'Description']}
              rows={[
                ['characters', 'query', 'List all characters'],
                ['character', 'query', 'Get single character by ID'],
                ['generateEventWikia', 'mutation', 'AI-generated wiki entry for a narrative event'],
                ['generateStoryline', 'mutation', 'AI storyline generation from prompt'],
                ['generateFromVideo', 'mutation', 'Extract wiki content from video using Gemini'],
                ['improveVideoPrompt', 'mutation', 'AI prompt refinement with universe context'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">Middleware</h3>
            <ul className="list-disc list-inside space-y-1">
              <li>
                <strong className="text-foreground">CORS</strong> &mdash; Configurable origin via{' '}
                <Code>CORS_ORIGIN</Code>
              </li>
              <li>
                <strong className="text-foreground">Rate Limiting</strong> &mdash; 100 requests/min
                per IP
              </li>
              <li>
                <strong className="text-foreground">Security Headers</strong> &mdash; Standard
                security headers (CSP, XSS, etc.)
              </li>
              <li>
                <strong className="text-foreground">Error Handler</strong> &mdash; Dev/prod modes
                with stack traces in dev
              </li>
              <li>
                <strong className="text-foreground">Logger</strong> &mdash; Request logging
              </li>
            </ul>
          </Section>

          {/* Storage Layer */}
          <Section id="storage" title="Storage Layer" icon={Upload}>
            <p>
              LOAR uses a <strong className="text-foreground">unified storage manager</strong> with
              priority-based provider fallback and background redundancy. Content is identified by
              SHA-256 hash and stored across multiple providers for resilience.
            </p>

            <h3 className="text-foreground font-semibold mt-4">Storage Providers</h3>
            <Table
              headers={['Provider', 'Network', 'Use Case']}
              rows={[
                [
                  'Pinata',
                  'IPFS network',
                  'Hot storage and public content delivery (highest priority)',
                ],
                ['Lighthouse', 'Filecoin', 'Permanent storage'],
                ['Firebase Storage', 'Google Cloud', 'Fast fallback for availability'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">How It Works</h3>
            <ol className="list-decimal list-inside space-y-2">
              <li>
                <strong className="text-foreground">Upload:</strong> Content is hashed (SHA-256) and
                uploaded to the highest-priority available provider
              </li>
              <li>
                <strong className="text-foreground">Manifest:</strong> A storage manifest is saved
                to Firestore mapping the content hash to provider-specific identifiers
              </li>
              <li>
                <strong className="text-foreground">Redundancy:</strong> Background queue replicates
                content to additional providers asynchronously
              </li>
              <li>
                <strong className="text-foreground">Resolution:</strong>{' '}
                <Code>resolve(contentHash)</Code> returns the best available URL by checking
                providers in priority order
              </li>
            </ol>

            <h3 className="text-foreground font-semibold mt-4">Upload Queue</h3>
            <p>
              The async upload queue uses in-memory job tracking with exponential backoff retry (3
              attempts). Jobs progress through: <Code>pending</Code> → <Code>processing</Code> →{' '}
              <Code>completed</Code> | <Code>failed</Code>.
            </p>
          </Section>

          {/* Authentication */}
          <Section id="auth" title="Authentication" icon={Shield}>
            <p>
              People sign in with a one-time code sent to their email, with a phone number and
              password, or with Google.
            </p>

            <h3 className="text-foreground font-semibold mt-4">Auth Flow</h3>
            <CodeBlock>{`1. POST /auth/email/start sends a code
2. POST /auth/email/verify checks it
   (Phone: POST /auth/phone/signup or /auth/phone/login with a password)
   (Google: POST /auth/google with the Google ID token)
3. The server sets an httpOnly session cookie (JWT)
4. tRPC requests send that cookie; the server verifies it
5. User context is available in procedures as ctx.user.uid`}</CodeBlock>

            <h3 className="text-foreground font-semibold mt-4">Key Files</h3>
            <Table
              headers={['File', 'Purpose']}
              rows={[
                ['apps/web/src/lib/wallet-auth.ts', 'useWalletAuth() hook and session state'],
                ['apps/server/src/routes/login.ts', 'Email, phone and Google sign-in'],
                ['apps/server/src/lib/firebase.ts', 'Firebase Admin SDK init (Firestore db)'],
                ['apps/server/src/lib/auth.ts', 'verifyAuth() middleware'],
                ['apps/server/src/lib/context.ts', 'Request context with authenticated user'],
              ]}
            />
          </Section>

          {/* AI Services */}
          <Section id="ai" title="AI Services" icon={Cpu}>
            <p>
              LOAR integrates multiple AI providers for generative media creation, wiki generation,
              and prompt refinement.
            </p>

            <h3 className="text-foreground font-semibold mt-4">Image Generation</h3>
            <Table
              headers={['Model', 'Provider', 'Capabilities']}
              rows={[
                ['Flux', 'FAL', 'High-quality text-to-image'],
                ['Nano Banana', 'FAL', 'Fast text-to-image generation'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">Video Generation</h3>
            <Table
              headers={['Model', 'Provider', 'Capabilities']}
              rows={[
                ['Veo3', 'FAL (Google)', 'Text-to-video, image-to-video'],
                ['Kling', 'FAL', 'Text-to-video, image-to-video'],
                ['Wan2.5', 'FAL', 'Text-to-video'],
                ['Sora', 'FAL (OpenAI)', 'Text-to-video'],
                ['RunwayGen3', 'FAL (Runway)', 'Image-to-video'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">Content AI</h3>
            <Table
              headers={['Service', 'Provider', 'Use Case']}
              rows={[
                [
                  'Wiki Generation',
                  'Google Gemini',
                  'Auto-generate wiki entries from events/videos',
                ],
                [
                  'Storyline Generation',
                  'Gemini / OpenAI',
                  'Create narrative storylines from prompts',
                ],
                [
                  'Prompt Improvement',
                  'Gemini',
                  'Refine video generation prompts with universe context',
                ],
                ['Video Analysis', 'Gemini', 'Extract narrative content from existing videos'],
              ]}
            />
          </Section>

          {/* Game NPCs */}
          <Section id="npcs" title="Game NPCs" icon={Bot}>
            <p>
              Characters from a universe can talk to players and hand out quests that fit its canon.
              They are served by the Universe API at <Code>https://api.loar.fun</Code>, and each one
              knows only what has happened by the story point you send.
            </p>
            <p>
              You need access to the universe&apos;s assets, its usage terms accepted, and a
              character its team has turned on for games. The universe id <Code>sandbox</Code> works
              with any key and gives fixed replies without audio.
            </p>

            <h3 className="text-foreground font-semibold mt-4">Endpoints</h3>
            <p>
              Paths start with <Code>/v1/universes/:id</Code>. <Code>:c</Code> is the character id.
            </p>
            <Table
              headers={['Method', 'Path', 'Description']}
              rows={[
                ['GET', '/npcs', 'Characters games may use'],
                ['GET', '/characters/:c/npc', 'Whether one is ready for you, and what blocks it'],
                ['GET', '/story-points', 'Moments a character can be placed at'],
                ['POST', '/characters/:c/dialogue', 'A reply, with optional voice and action'],
                ['POST', '/characters/:c/quests', 'Quests checked against canon'],
                ['POST', '/characters/:c/barks', 'Short lines to ship with your game'],
                ['POST', '/scenes', 'Two to four characters talking to each other'],
                [
                  'GET, PATCH, DELETE',
                  '/characters/:c/players/:playerId',
                  'What a character remembers about a player',
                ],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">NPC Kit</h3>
            <p>
              The relay runs on your server and holds the API key, so the key never ships inside the
              game.
            </p>
            <ul className="space-y-1">
              {NPC_KIT.map(([file, use]) => (
                <li key={file}>
                  <a
                    href={`/npc-kit/${file}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs text-primary hover:underline"
                  >
                    {file}
                  </a>{' '}
                  &mdash; {use}
                </li>
              ))}
            </ul>
            <p>
              To try it, put the relay, <Code>loar-npc.js</Code> and <Code>example.html</Code> in
              one folder, run this, then open <Code>http://localhost:8787</Code>:
            </p>
            <CodeBlock title="Sandbox character">
              {`LOAR_API_KEY=loar_... LOAR_UNIVERSE=sandbox LOAR_CHARACTERS=ent_sbx_ember \\
  node loar-npc-relay.mjs`}
            </CodeBlock>

            <h3 className="text-foreground font-semibold mt-4">With an AI Assistant</h3>
            <p>
              Connect LOAR&apos;s MCP server, then ask for a character from your universe as a
              talking NPC in your game.
            </p>
            <CodeBlock>{`claude mcp add --transport http loar https://mcp.loar.fun/mcp`}</CodeBlock>

            <h3 className="text-foreground font-semibold mt-4">Limits</h3>
            <Table
              headers={['What', 'Per account, per hour']}
              rows={[
                ['Lines of dialogue', '300'],
                ['Quest calls', '40'],
                ['Barks and scenes together', '40'],
              ]}
            />
            <p>
              All your players share these limits. Barks and scenes can be generated once and
              shipped with the game, so playing them again uses nothing.
            </p>
            <p>
              Full reference:{' '}
              <a
                href={`${UNIVERSE_API_DOC}#npc-dialogue-and-quests`}
                target="_blank"
                rel="noreferrer"
                className="text-primary hover:underline"
              >
                NPC dialogue and quests
              </a>{' '}
              and{' '}
              <a
                href={`${UNIVERSE_API_DOC}#put-a-character-in-your-game`}
                target="_blank"
                rel="noreferrer"
                className="text-primary hover:underline"
              >
                putting a character in your game
              </a>
              .
            </p>
          </Section>

          {/* API Reference */}
          <Section id="api" title="API Reference" icon={Network}>
            <h3 className="text-foreground font-semibold">Server API (tRPC)</h3>
            <p>
              The tRPC API is type-safe end-to-end. The client is configured at{' '}
              <Code>apps/web/src/utils/trpc.ts</Code> and sends the session cookie with every
              request.
            </p>
            <CodeBlock title="tRPC Client Usage">{`import { trpcClient } from '@/utils/trpc';

// Query
const universes = await trpcClient.universes.getAll.query();

// Mutation (image generation)
const result = await trpcClient.image.generateImage.mutate({
  prompt: "A cyberpunk cityscape",
  model: "flux",
});`}</CodeBlock>
          </Section>

          {/* Environment Variables */}
          <Section id="env" title="Environment Variables" icon={Key}>
            <p>
              All environment variables are centralized in a single <Code>.env</Code> file at the
              monorepo root. Vite variables are prefixed with <Code>VITE_</Code> for client-side
              exposure.
            </p>

            <h3 className="text-foreground font-semibold mt-4">Firebase</h3>
            <Table
              headers={['Variable', 'Description']}
              rows={[
                [
                  'FIREBASE_SERVICE_ACCOUNT',
                  'Firebase Admin service account JSON (inline or base64)',
                ],
                ['FIREBASE_SERVICE_ACCOUNT_PATH', 'Alternative: path to service account JSON file'],
                ['FIREBASE_STORAGE_BUCKET', 'Firebase Storage bucket name'],
                ['VITE_FIREBASE_API_KEY', 'Firebase client API key'],
                ['VITE_FIREBASE_AUTH_DOMAIN', 'Firebase Auth domain'],
                ['VITE_FIREBASE_PROJECT_ID', 'Firebase project ID'],
                ['VITE_FIREBASE_STORAGE_BUCKET', 'Firebase Storage bucket (client)'],
                ['VITE_FIREBASE_MESSAGING_SENDER_ID', 'Firebase messaging sender ID'],
                ['VITE_FIREBASE_APP_ID', 'Firebase app ID'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">Server & Client</h3>
            <Table
              headers={['Variable', 'Default', 'Description']}
              rows={[
                ['PORT', '3000', 'Server port'],
                ['CORS_ORIGIN', '', 'Allowed CORS origin (required in production)'],
                ['VITE_SERVER_URL', 'http://localhost:3000', 'Backend URL for frontend'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">AI Services</h3>
            <Table
              headers={['Variable', 'Description']}
              rows={[
                ['FAL_KEY', 'FAL.ai API key for image/video generation'],
                ['GOOGLE_API_KEY', 'Google Generative AI (Gemini) key'],
                ['OPENAI_API_KEY', 'OpenAI API key'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">Sign-in</h3>
            <Table
              headers={['Variable', 'Description']}
              rows={[['SIWE_JWT_SECRET', 'Secret that signs session cookies']]}
            />

            <h3 className="text-foreground font-semibold mt-4">Storage</h3>
            <Table
              headers={['Variable', 'Default', 'Description']}
              rows={[
                ['PINATA_JWT', '', 'Pinata IPFS API token'],
                ['PINATA_GATEWAY_URL', '', 'Pinata IPFS gateway URL'],
                ['LIGHTHOUSE_API_KEY', '', 'Lighthouse Filecoin API key'],
                [
                  'STORAGE_PROVIDER_PRIORITY',
                  'pinata,lighthouse,firebase',
                  'Provider priority order',
                ],
              ]}
            />
          </Section>

          {/* Deployment */}
          <Section id="deployment" title="Deployment" icon={GitBranch}>
            <h3 className="text-foreground font-semibold">Development</h3>
            <CodeBlock title="Getting Started">{`# Install dependencies
pnpm install

# Start all services in development
pnpm dev

# This starts:
#   apps/web     → http://localhost:5173 (Vite dev server)
#   apps/server  → http://localhost:3000 (Hono server)
`}</CodeBlock>

            <h3 className="text-foreground font-semibold mt-4">Docker</h3>
            <p>
              Each app has its own Dockerfile using multi-stage builds with{' '}
              <Code>node:20-alpine</Code>.
            </p>
            <Table
              headers={['Service', 'Port', 'Health Check']}
              rows={[
                ['web', '3001', 'wget http://localhost:3001'],
                ['server', '3000', 'curl http://localhost:3000/health'],
              ]}
            />

            <h3 className="text-foreground font-semibold mt-4">CI/CD</h3>
            <p>Two GitHub Actions workflows:</p>
            <ul className="list-disc list-inside space-y-1">
              <li>
                <strong className="text-foreground">ci.yml:</strong> Quality checks (format, lint,
                type-check), builds and tests
              </li>
              <li>
                <strong className="text-foreground">deploy.yml:</strong> Auto-deploy on push to{' '}
                <Code>main</Code> &mdash; SSH into server, git pull, pnpm install/build, docker
                compose restart
              </li>
            </ul>
          </Section>

          <div className="mt-8 border-t border-border pt-6 text-center text-xs text-muted-foreground">
            <p>{BRAND.title}</p>
            <p className="mt-1">loar.fun</p>
          </div>
        </main>
      </div>
    </div>
  );
}
