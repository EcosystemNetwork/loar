# Branch protection for `main`

> **DRAFT — pending owner approval.**  
> This file and [`.github/rulesets/protect-main.json`](../../.github/rulesets/protect-main.json) are reviewable config only. This pull request does **not** apply them to live GitHub settings.

## Intended rules

Once imported and set to Active, `main` would:

1. Require a pull request before merging
2. Require **one** approving review
3. Block force pushes (`non_fast_forward`)
4. Block branch deletion
5. Require only these status checks, which run on every pull request to this repository:
   - `CI Gate` (aggregates Code Quality, Build, Web App, Browser Tests, Server Tests, Model Matrix Smoke)
   - `Dependency Audit`
   - `Secrets Scan (gitleaks)`

Checks **not** required, because they do not reliably run on every PR:

| Check                                        | Why it is omitted                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| Cost drift, pricing staleness, README review | Schedule / manual only                                                        |
| GPU desktop                                  | Feature branch and tags only                                                  |
| Deploy to Railway                            | Runs after CI on `main`, not on PRs                                           |
| Netlify redirect/header/pages checks         | Tied to the Netlify app; names include the site slug; not a substitute for CI |
| Vercel Agent Review                          | Neutral / not part of this repo’s required CI                                 |
| Supabase Preview                             | Observed as skipped                                                           |

`CI Gate` is the single CI rollup documented in `.github/workflows/ci.yml`. Requiring the rollup plus the two security jobs avoids blocking merges on jobs that never start.

## Owner bypass (pull requests only)

The ruleset grants bypass to GitHub user `EcosystemNetwork` (user id `86893562`) with `bypass_mode: pull_request`.

That mode means:

- The owner still cannot push straight to `main`, force-push `main`, or delete `main`.
- The owner **can** merge a pull request without meeting the review and status-check rules.

Write collaborators (`MikailR`, `TheMasterClaw`, `Principursa`, `madschristensen99`, `emmanuelakwasi`) are **not** on the bypass list. They would need a PR, one approval, and green required checks.

### Why the bypass exists

GitHub does not allow a user to approve their own pull request. The last 40 PRs were authored by `EcosystemNetwork`, and that account is the only admin. A ruleset that required one approving review **without** a bypass would lock the owner out of merging their own work.

### Tradeoff

The review rule is real for write collaborators and weak for owner-authored PRs. Until a second trusted reviewer exists, most merges will still be owner merges. The bypass also lets the owner merge a PR whose required checks failed. Use it only when blocked; do not treat it as a normal path.

A later tightening, after a second reviewer is available: remove the bypass and keep the one-review rule.

If GitHub import rejects the `User` actor, add the bypass in the UI: repository **Settings → Rules → Rulesets → Bypass list → EcosystemNetwork → For pull requests only**. Do not choose **Always allow**. Do not add the write role.

## Import steps (owner only, after reviewing this PR)

Do these only if you want the rules live. This PR does not do them.

1. Open `https://github.com/EcosystemNetwork/loar/settings/rules`
2. **New ruleset → Import a ruleset**
3. Upload `.github/rulesets/protect-main.json`
4. Confirm target is `main`, enforcement is Active, and bypass is **For pull requests only** for `EcosystemNetwork`
5. Confirm required checks are exactly `CI Gate`, `Dependency Audit`, and `Secrets Scan (gitleaks)`
6. Save

To rehearse without enforcing, GitHub Evaluate mode is an Enterprise feature and is not assumed here. Review the JSON in this PR instead.

## Approval

| Role  | Name | Date | Decision |
| ----- | ---- | ---- | -------- |
| Owner |      |      | Pending  |
