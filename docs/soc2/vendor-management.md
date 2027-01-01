# Vendor Management Policy

> **DRAFT — pending owner approval.**  
> Not a statement of SOC 2 compliance. A vendor appears here because the repository references it. That is not proof the production account is active, paid, or covered by a DPA.

**Policy owner:** LOAR owner  
**Review cadence (proposed):** annually, and before a new vendor receives personal data or production secrets

## 1. Purpose

Know which third parties can affect LOAR security, availability, or personal data, and review them before and during use.

## 2. Policy statements (proposed)

1. Keep the inventory in section 4 current when a key, SDK, or deploy path is added or removed.
2. Before a new vendor receives personal data, production credentials, or user content, record: purpose, data shared, region if known, MFA on the vendor console, and whether a DPA is needed.
3. Prefer vendors that support MFA and scoped API keys.
4. Rotate vendor keys on the schedule in [secrets-rotation.md](../secrets-rotation.md).
5. Do not paste vendor secrets, account emails, or non-public hostnames into this public repository.
6. A partner logo on the marketing site is not by itself evidence of a data-processing relationship. Those rows are marked separately.

## 3. Review questions (proposed)

For each **in-use** vendor: Is MFA on? Who can log in? What data leaves LOAR? Can the key be scoped and rotated? What happens if the vendor is down? Is there a DPA or equivalent terms page on file (privately)?

## 4. Vendor inventory

Sources: `docs/deployment.md`, `docs/environment.md`, `.env.example`, `apps/server/src/lib/env.ts`, `docs/security.md`, privacy policy third-party section, `apps/web/src/lib/partners.ts`, GitHub workflows.

**In use in code** means the server or a workflow can call the service when configured. Whether production currently has the key set is **unverified** from this repository.

### 4.1 Hosting, data, and delivery

| Vendor                  | Role                                                | Evidence                                                               | Data / access                                                       | Status                         |
| ----------------------- | --------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------ |
| GitHub                  | Source, CI, Railway deploy workflow                 | `.github/workflows/*`                                                  | Source code; Actions secrets                                        | In repo                        |
| Netlify                 | Web frontend `loar.fun`                             | `docs/deployment.md`, `netlify.toml`                                   | Public site build; dashboard env                                    | In repo                        |
| Railway                 | API, MCP gateway, Redis, storyboard worker          | `docs/deployment.md`, `deploy-railway.yml`                             | Server env, Redis, logs                                             | In repo                        |
| Google Firebase / GCP   | Firestore, Firebase Storage, backup exports         | `docs/database.md`, `docs/disaster-recovery.md`, `firebase-storage.ts` | Account and content metadata; media fallback                        | In repo                        |
| Redis (Railway)         | Queues and rate limits                              | `docs/deployment.md`                                                   | Ephemeral job and session-adjacent state                            | In repo                        |
| MongoDB Atlas model API | Voyage embeddings for canon memory and scene search | `mongodb-embeddings.ts`, `docs/environment.md`                         | Canon / caption text sent for embedding when the admin switch is on | In repo; switch off by default |
| Expo / EAS              | Mobile builds                                       | `docs/deployment.md`                                                   | App binaries                                                        | In repo                        |

Canon embeddings are stored in Firestore after the MongoDB API returns vectors. This repository has **no** MongoDB database URI.

### 4.2 Identity, messaging, and monitoring

| Vendor               | Role                                                | Evidence                                             | Status                                                                   |
| -------------------- | --------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Google OAuth         | Google sign-in token check                          | `docs/environment.md`                                | In repo                                                                  |
| Resend               | Email sign-in codes and notices                     | `apps/server/src/lib/email.ts`                       | In repo                                                                  |
| Sentry               | Error monitoring                                    | `apps/server/src/lib/sentry.ts`, privacy policy      | In repo; inert if DSN unset                                              |
| PostHog              | Product analytics                                   | `docs/analytics.md`                                  | In repo; no-op if key unset                                              |
| Slack                | Kill-switch and abuse webhooks                      | `apps/server/src/lib/slack.ts`                       | In repo; no-op if unset                                                  |
| Grafana / Prometheus | Metrics dashboards                                  | `ops/grafana/README.md`, incident runbook            | Dashboards in repo; whether a live Grafana is deployed is **unverified** |
| npm                  | MCP package publish                                 | `docs/mcp-publish-runbook.md`                        | In repo                                                                  |
| AWS KMS              | Optional envelope encryption for user provider keys | `provider-keys/crypto.ts`, `PROVIDER_KEY_KMS_KEY_ID` | Optional; production use **unverified**                                  |

Phone sign-in uses a password and recovery email. The repository states phone accounts need no SMS vendor (`docs/incident-response.md`).

### 4.3 Storage and safety

| Vendor             | Role               | Evidence                                   | Status                                     |
| ------------------ | ------------------ | ------------------------------------------ | ------------------------------------------ |
| Pinata             | IPFS pinning       | `.env.example`, privacy policy             | In repo                                    |
| Lighthouse         | Filecoin / IPFS    | `.env.example`, privacy policy             | In repo                                    |
| Microsoft PhotoDNA | CSAM hash matching | `csam-providers.ts`, `docs/environment.md` | In repo; production needs PhotoDNA or Hive |
| Hive               | CSAM detection     | same                                       | In repo                                    |

Do not disable these scanners as part of vendor cleanup.

### 4.4 AI and media providers

These appear as server env vars, registries, or the public model docs. Production key presence is **unverified**.

| Vendor                       | Typical env / code   | Notes                                       |
| ---------------------------- | -------------------- | ------------------------------------------- |
| fal.ai                       | `FAL_KEY`            | Many image/video routes                     |
| Google Gemini / Imagen / Veo | `GOOGLE_API_KEY`     | Wiki, VLM, some media                       |
| OpenAI                       | `OPENAI_API_KEY`     | Storyline and some media                    |
| ByteDance ModelArk           | `BYTEDANCE_API_KEY`  | Seedance and related                        |
| Z.AI                         | `ZAI_API_KEY`        | Chat, vision, media                         |
| Groq                         | `GROQ_API_KEY`       | LLMs and transcription                      |
| Nebius Token Factory         | `NEBIUS_API_KEY`     | Showrunner; off until admin switch          |
| Nimble                       | `NIMBLE_API_KEY`     | NPC web search when enabled                 |
| Meshy                        | `MESHY_API_KEY`      | 3D                                          |
| Tripo3D                      | `TRIPO_API_KEY`      | 3D rigging                                  |
| ElevenLabs                   | `ELEVENLABS_API_KEY` | Voice                                       |
| Deepgram                     | `DEEPGRAM_API_KEY`   | TTS / STT                                   |
| Cartesia                     | `CARTESIA_API_KEY`   | TTS for credit-paid jobs                    |
| AssemblyAI                   | `ASSEMBLYAI_API_KEY` | Captions; some Anthropic-via-Assembly paths |
| MiniMax                      | `MINIMAX_API_KEY`    | Hailuo video                                |
| Pollo                        | `POLLO_API_KEY`      | Video; BYOK registry                        |
| SambaNova                    | `SAMBANOVA_API_KEY`  | Optional director / LLM path                |

User BYOK keys, when stored, are encrypted by the server (`docs/security.md`).

### 4.5 Marketing partners (not automatically processors)

`apps/web/src/lib/partners.ts` lists Nimble, Nebius, Sarvam AI, Cartesia, Composio, and MongoDB, plus a Free.ai acknowledgement. Nimble, Nebius, Cartesia, and MongoDB also appear in server code. **Sarvam AI, Composio, and Free.ai** are **unverified** as data processors from server env in this draft; confirm before adding them to a DPA list.

### 4.6 Domain and DNS

The public names `loar.fun`, `api.loar.fun`, and `mcp.loar.fun` are in repository docs. The registrar and DNS host are **unverified**.

## 5. Offboarding (proposed)

When a vendor is retired: revoke keys, remove env vars, update this inventory, and confirm no remaining personal data at the vendor if the contract allows deletion.

## 6. Approval

| Role  | Name | Date | Decision |
| ----- | ---- | ---- | -------- |
| Owner |      |      | Pending  |
