# Trust Model

What you rely on LOAR for, and who can do what.

## LOAR runs the service

Accounts, universes, wiki entries, credits and permissions live in LOAR's database. You rely on LOAR to keep them available and correct. Media files are also pinned to IPFS and Filecoin, so a file can be fetched by its content hash without LOAR's servers.

## Platform admins

Admins are the account IDs listed in `ADMIN_ADDRESSES` on the server. They can:

- Edit, feature, hide or remove any universe or item
- Grant credits and change credit packages
- Review flags and takedown requests
- Switch features on or off at `/admin/ops`

Config changes and moderation decisions are written to audit logs.

## Universe owners and teams

| Role                         | Can do                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| **Owner**                    | Everything in the universe: settings, privacy, team, canon, API access, the shared credit pool |
| **Team: admin or moderator** | Edit, and decide what becomes canon                                                            |
| **Team: contributor**        | Draft and edit, but not publish canon                                                          |
| **Everyone else**            | View public universes, comment, and submit work where the owner allows it                      |

Canon votes count one per person. Only the owner and team can vote.

A universe that was once handed to a shared multi-signature wallet belongs to the account that set it up.

## Payments

Card payments go through Stripe. The server grants credits only after Stripe confirms the payment. Credits are a balance in LOAR's database; they cannot be withdrawn or traded.

## Rate limiting

The server uses a sliding-window rate limiter, in memory by default or in Redis when `REDIS_URL` is set (needed when more than one server runs). Set `TRUST_PROXY=true` only behind a proxy that overwrites the forwarded-for headers; otherwise clients could fake their address. API keys have their own limit, 60 requests a minute by default.
