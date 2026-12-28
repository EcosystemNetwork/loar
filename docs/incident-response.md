# Incident Response Runbook

**Audience**: on-call engineers and admins at LOAR.
**Scope**: operational response to production issues.

---

## Severity Levels

| SEV      | Definition                                                                                                                                                        | Response time                     | Who's paged                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------- |
| **SEV1** | Funds at risk, user data exposed, or platform completely down. Examples: runaway AI spend, compromised admin key, production Firestore wiped.                     | Immediate — page within 5 minutes | Primary on-call + backup + incident commander |
| **SEV2** | Major feature broken or degraded for a significant share of users. Examples: generation queue stuck, auth returning 500s, storage provider down with no fallback. | 15 min response                   | Primary on-call                               |
| **SEV3** | Minor bug, single-user impact, or cosmetic regression. Examples: one route 404, admin UI rendering glitch.                                                        | Handle in normal hours            | File an issue                                 |

When in doubt, escalate up. Downgrading later is free; missing a SEV1 is not.

---

## First 5 Minutes

Run this in order, for any SEV1 or SEV2:

1. **Open the situation room** — Slack thread in `#ops`, link to anything you look at so the next person can pick up. Start an incident doc: time, symptom, affected surface.
2. **Check the dashboards** — Grafana (scrapes `/metrics`): RPS, p95, error rate per route, AI spend rate, queue depth, circuit-breaker state. Sentry: new issue spike on server + web.
3. **Check the health endpoint** — `curl https://api.loar.fun/health`. Reveals Firestore availability, Redis health, queue depth, and which circuit breakers are open.
4. **Decide: mitigate or investigate first?** — if users are bleeding money/data, mitigate immediately (see kill-switch playbook below) and investigate after. Otherwise gather evidence so the fix doesn't mask the root cause.

---

## Kill-Switch Playbook

Location: [`/admin/ops`](../apps/web/src/routes/admin/ops.tsx). Requires an account ID in `ADMIN_ADDRESSES`.

| Symptom                                                                    | Flip off                                                                |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| AI spend is hockey-sticking; provider bill is going to hurt                | `generationEnabled`                                                     |
| Stripe purchase flow is misbehaving (double-charges, wrong totals)         | `purchaseEnabled`                                                       |
| Automated account creation is running wild (signup abuse)                  | `registrationEnabled`                                                   |
| Spend cap itself is the problem (legit big-client partner being throttled) | `monthlySpendCapEnabled` — then raise the cap or add a bypass allowlist |

**What the flip does**: writes `platformConfig/fees`, audited to `platformConfigAudit` with your UID and timestamp. Clients feel the change within ~60s (the in-process config cache TTL). Kill switches emit a Slack alert so the rest of the team sees it without you DMing. Nothing destructive — the switch is reversible by flipping it back.

**What the flip does NOT do**: stop in-flight jobs. A generation that's already in the BullMQ queue at the moment of the flip will complete. If you need to drain in-flight jobs, use the separate procedure: scale the worker service to zero replicas (`docker compose up --scale worker=0` or the equivalent for your host).

---

## Common Scenarios

### Billing runaway / AI spend hockey-sticks

**Signal**: `loar_ai_generation_total` on Grafana, or the provider dashboard, shows a sharp climb. Abuse detector may have produced an `abuseFlags` row and Slack ping.

1. Flip `generationEnabled=false` in `/admin/ops`. ← Stops the bleed.
2. Open the Abuse Flags panel on the same page. Find the offending account(s).
3. If a single account is responsible: confirm the flag, then decide — dismiss if legit (update the cap), ban if abuse (take the address out of `VITE_ADMIN_ADDRESSES` / `ADMIN_ADDRESSES` isn't relevant; for a user ban, add them to an allowlist-check in `auth.ts` or simply drop their session via `revokeToken`).
4. If it's distributed abuse: raise `monthlySpendCapCredits` to a tighter value before re-enabling, or temporarily lower the rate-limit thresholds in [`apps/server/src/middleware/rate-limit.ts`](../apps/server/src/middleware/rate-limit.ts).
5. Re-enable `generationEnabled`. Watch the dashboard for 15 minutes before logging the incident closed.

### Abuse-detector flag in Slack

**Signal**: `#ops` Slack: "Abuse detector: account flagged".

1. Open `/admin/ops` → Abuse Flags → filter `open`.
2. Find the row by the flag id in the Slack message. Review: is this a known partner? Do they have a pattern of cap-adjacent behaviour or is this a cliff?
3. **Confirm** only if you've verified abuse — that's the audit trail. **Dismiss** when it's expected. Either way the row stops pinging (6h cooldown already applied).
4. If you confirm an attacker: rotate any keys they might have touched (storage bucket signing keys, Stripe payment intents, etc.) and add a follow-up Linear task for pattern hardening.

### Kill-switch flipped by someone else

**Signal**: `#ops` Slack: "Kill switch flipped OFF".

1. If you flipped it, move on.
2. If you didn't, ping the signer (`Changed by <uid>` in the alert). Worst case there's a compromised admin key — if you can't reach the signer in 10 minutes, assume compromise and rotate `ADMIN_ADDRESSES` server-side to a known-good account.

### Storage provider down

**Signal**: `/health` shows `pinata` or `lighthouse` circuit breaker in `open` state. Gallery uploads failing with 503.

1. The StorageManager should fail over to the next provider by priority — check `loar_storage_upload_total{status="fallback"}` on Grafana; if it's non-zero, the system is handling it.
2. If ALL providers are open: file a SEV2, page storage team. Temporary mitigation: flip `generationEnabled=false` so new content can't pile up waiting for upload.

### Firestore read failures on spend-cap check

**Signal**: Server logs show read errors out of `services/spend-cap.ts`; users report "Monthly spend cap reached" errors when they haven't hit it.

Note: the spend-cap path is fail-closed — a Firestore outage surfaces as a user-visible 500. This is intentional so an outage doesn't silently disable billing protection.

1. Confirm outage via Firebase Status Page and `/health`.
2. Short-term mitigation: flip `monthlySpendCapEnabled=false` in `/admin/ops`. This lets spends proceed without the cap. Re-enable the moment Firestore recovers.
3. Watch `loar_credits_transactions_total` — if the counter is still incrementing, the deduction itself is working.

### Sign-in failing

**Signal**: Sentry spike on `/auth/email/start`, `/auth/phone/start` or `/auth/*/verify`. Users can't sign in.

1. `/health` → check `redis` and `firebase`. Codes and accounts are stored in Firestore, so sign-in fails while it is down. File SEV1.
2. "Email delivery not configured" (503) means `RESEND_API_KEY` is missing. If codes are sent but don't arrive, check the Resend dashboard and the sending domain.
3. Phone accounts use a password and need no outside service. Only their password reset uses email, so it stops when email does.
4. Google sign-in is separate and keeps working if email is down.

### Generation queue backing up

**Signal**: `loar_queue_depth{queue="generation",state="waiting"}` climbs on Grafana. `/status` shows a growing Waiting number. Users complain that their generation hasn't started.

This is a capacity problem, not a bug — workers aren't consuming as fast as jobs arrive. Two usual causes:

1. **Demand spike** — more users hit `Create` than normal. Workers are fine, just outnumbered.
2. **Provider stall** — a provider (FAL, Seedance) is slow or rate-limiting. Workers are busy waiting on upstream.

Response:

1. Check `loar_circuit_breaker_state` on Grafana (or `/status` → External providers). If a provider is in `open` or `half_open` state, cause #2 is it — flip the relevant generation model off in admin config or wait for the breaker to close.
2. If all breakers are green, it's demand. In production the `loar` service on Railway runs the jobs itself, so raise its `WORKER_CONCURRENCY` (default 5) and let it redeploy. Watch its CPU and memory, because jobs share them with the API. If that isn't enough, add a separate worker service.

   Self-hosted with Docker, add workers instead:

   ```bash
   docker compose -f docker-compose.prod.yml up -d --scale worker=10 --no-recreate
   ```

   See [scale-readiness-10k.md § Horizontal Scaling Playbook](./scale-readiness-10k.md#horizontal-scaling-playbook) for sizing math.

3. If the queue is >500 deep AND you have no headroom for more workers: flip `generationEnabled=false` in [`/admin/ops`](../apps/web/src/routes/admin/ops.tsx) to stop new admission, then let existing jobs drain before re-enabling. The BullMQ admission gate (`MAX_QUEUED_GENERATIONS`) should have caught this earlier — check it's not set too high.
4. After mitigation: note the peak queue depth + duration in the post-mortem. This calibrates the next worker-count default.

### DMCA counter-notice received — decide: putback or freeze?

**Signal**: email from the `/dmca` counter-notice form, or Slack ping from the putback job when the 14-day hold is near expiry.

Per 17 U.S.C. § 512(g), when a counter-notice comes in we MUST either restore the content after 10–14 business days OR receive proof the original claimant filed a court action. Auto-putback does #1 for us; #2 requires operator action.

1. Review the counter-notice in [`/admin/ops`](../apps/web/src/routes/admin/ops.tsx) (DMCA section, once the UI ships) or via `admin.listCounterNotices` tRPC.
2. Check whether the original claimant has filed a court action against the respondent. Typical evidence: a case number and filing court.
3. **If yes — freeze the putback timer:**
   - Call `admin.markCourtAction({ takedownId, caseReference })`. Sets the takedown status to `court_action_filed` and the auto-putback job will skip that row.
   - The content stays down until the case resolves (or an admin manually reinstates).
4. **If no — let the timer run:**
   - Do nothing. After `DMCA_PUTBACK_HOLD_DAYS` (default 14) the putback job will auto-restore the content, write an immutable audit row, and Slack-alert `#ops`.
   - To force the sweep immediately (e.g. staging test, or post-incident backlog), call `admin.runDmcaPutbackSweep` — it respects the hold period so won't release anything early.
5. File the decision + supporting documents in the legal archive so we can produce them if the safe-harbor defence is ever challenged.

Never manually flip a counter-noticed content back to `active` without either the court-action freeze or the auto-putback having fired. The audit log is the legal defence; bypassing it removes the defence.

### Session secret rotation (scheduled or emergency)

Rotation is built into [`apps/server/src/lib/session.ts`](../apps/server/src/lib/session.ts) via dual-key verification: `SIWE_JWT_SECRET` (active, used for signing) and `SIWE_JWT_SECRET_PREVIOUS` (accepted for verification only). Tokens issued under the old secret keep working until their 24h TTL expires.

**Scheduled rotation (every 90 days, INFRA-02):**

1. Generate a new secret: `openssl rand -hex 32`.
2. In your secret manager (Doppler / Infisical / GCP Secret Manager), set:
   - `SIWE_JWT_SECRET_PREVIOUS` = current `SIWE_JWT_SECRET` value.
   - `SIWE_JWT_SECRET` = the new hex value.
3. Deploy. New sign-ins mint tokens under the new secret; existing tokens keep working.
4. **Wait 24 hours** (matches the JWT TTL). Do not skip — skipping logs every active user out.
5. Remove `SIWE_JWT_SECRET_PREVIOUS` from the secret store. Re-deploy.

**Emergency rotation (secret is suspected leaked):**

1. Generate a new secret as above.
2. Set `SIWE_JWT_SECRET` to the new value. **Do not set** `SIWE_JWT_SECRET_PREVIOUS` — this invalidates every active session immediately (the whole point of an emergency).
3. Deploy. Everyone has to sign in again.
4. Post in `#ops`: we emergency-rotated, everyone must sign in again; link the incident doc.
5. If the leak also affected `FIREBASE_SERVICE_ACCOUNT`, rotate that too.

Failure mode to avoid: rotating `SIWE_JWT_SECRET` without setting `SIWE_JWT_SECRET_PREVIOUS` outside an emergency. You'll log every active user out at once, Sentry will light up with false alarms, and your sign-in page will be a bottleneck for ~15 minutes while everyone retries.

---

## Tools Reference

| Tool                        | What it's for                                       | URL                                                                                                   |
| --------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Grafana (or equivalent APM) | p95 latency, RPS, error rate, AI spend, queue depth | Internal — see `docs/environment.md`                                                                  |
| Sentry web                  | JavaScript errors, session replay on errors         | `sentry.io/org/loar/`                                                                                 |
| Sentry server               | Server exceptions, unhandled rejections             | Same org                                                                                              |
| `/health`                   | Liveness + dependency status                        | `https://api.loar.fun/health`                                                                         |
| `/metrics`                  | Prometheus scrape target                            | `https://api.loar.fun/metrics` (bearer token `METRICS_AUTH_TOKEN`; 404 in production until it is set) |
| `/admin/ops`                | Feature kill switches, spend cap, abuse flags       | `https://loar.fun/admin/ops`                                                                          |
| `/admin/moderation`         | Content flags, DMCA takedowns, audit log            | `https://loar.fun/admin/moderation`                                                                   |
| `platformConfigAudit`       | Who changed what config and when                    | Firestore → server-only; query via admin tRPC                                                         |

---

## After an Incident

Every SEV1 and SEV2 gets a post-mortem within 72 hours. Template:

```markdown
# Incident — <date> — <one-line summary>

**Severity**: SEV1/2/3
**Start**: <first evidence>
**End**: <fully mitigated>
**Duration**: <minutes>

## What happened

<user-visible impact, in plain words>

## Timeline

- HH:MM — first alert fired
- HH:MM — on-call acknowledged
- HH:MM — mitigation applied (link to admin/ops audit row)
- HH:MM — root cause identified
- HH:MM — permanent fix deployed

## Root cause

<technical explanation; link to code + commit>

## Why this wasn't caught earlier

<honestly — missing monitor, untested path, assumption that broke>

## Action items

- [ ] <specific fix or monitor> — owner, due date
```

Post-mortems live under `docs/postmortems/<YYYY-MM-DD>-<slug>.md`. Blameless; the point is to harden the system, not to assign fault.

---

## On-Call Rotation

TBD — rotation schedule lives in PagerDuty/OpsGenie once it's set up. For now, the primary admin address in `ADMIN_ADDRESSES` is the de-facto on-call. Before inviting public users at scale, formalise this: minimum two engineers, weekly rotation, documented escalation path.

---

## Related

- [docs/scale-readiness-10k.md](./scale-readiness-10k.md) — the broader plan this runbook is part of (Phase 6).
- [docs/disaster-recovery.md](./disaster-recovery.md) — data-loss / Firestore-wipe scenarios.
