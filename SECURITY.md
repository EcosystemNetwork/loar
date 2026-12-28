# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| `main`  | :white_check_mark: |
| Older   | :x:                |

## Reporting a Vulnerability

We take security seriously. If you believe you have found a security vulnerability, please report it responsibly.

### How to Report

**DO NOT** open a public GitHub issue for security vulnerabilities.

1. **Email**: Send a detailed report to **security@loar.fun**
2. **Subject line**: `[SECURITY] Brief description of the issue`
3. **Include**:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact assessment
   - Suggested fix (if any)

### Response Timeline

| Stage              | Timeline                                    |
| ------------------ | ------------------------------------------- |
| Acknowledgment     | Within 48 hours                             |
| Initial assessment | Within 5 business days                      |
| Resolution target  | Within 30 days for critical issues          |
| Public disclosure  | After fix is deployed + 30-day grace period |

### Bug Bounty Program

We offer rewards for responsibly disclosed vulnerabilities based on severity:

| Severity     | Reward Range     | Examples                                                                   |
| ------------ | ---------------- | -------------------------------------------------------------------------- |
| **Critical** | $5,000 – $25,000 | Mass account takeover, payment or credit theft, exposure of server secrets |
| **High**     | $2,000 – $5,000  | Access control bypass, reading or changing another user's private data     |
| **Medium**   | $500 – $2,000    | DoS on critical paths, information disclosure                              |
| **Low**      | $100 – $500      | Non-critical DoS, minor information leaks                                  |

### Scope

**In scope:**

- Server-side authentication and authorization (`apps/server/src/`)
- Sign-in by email code, phone and password, and Google, and session management
- BYOK provider keys store (`apps/server/src/services/provider-keys/`) — encryption, key isolation, dispatcher routing
- Payment and credit handling logic (reserve / reconcile primitives in `services/credit-reservation/`)
- Storage upload and retrieval paths (Pinata, Lighthouse, Firebase fallback) + CSAM moderation gate
- Outbound webhook HMAC signing
- MCP server tool surface (`apps/mcp/`) — scope gates, rate limits

**Out of scope:**

- Third-party dependencies (report upstream)
- Issues requiring physical access
- Social engineering attacks
- Frontend-only cosmetic issues

### Eligibility

- First reporter of a unique vulnerability
- Must not exploit the vulnerability beyond proof-of-concept
- Must not access or modify other users' data
- Must comply with applicable laws
- Must not be a current or recent (< 6 months) team member

### Safe Harbor

We will not pursue legal action against researchers who:

- Act in good faith and follow this policy
- Avoid privacy violations, data destruction, and service disruption
- Report findings promptly and do not publicly disclose before resolution
- Do not exploit findings for personal gain beyond the bounty program

### Related docs

- [Bug Bounty (extended)](docs/bug-bounty.md) — scope details, payout matrix, triage SLA
- [Security overview](docs/security.md) — how accounts, keys, payments and content are protected
