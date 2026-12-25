# edge-cache

TTL cache in Postgres for Deno/Supabase edge functions: memory + database two-level cache, tags, project namespacing, pattern/tag/project/age invalidation.

**Share code, not a deployment.** Source to study, fork, and deploy yourself. No hosted demo. Authentication, JWT verification, rate limiting, and CORS restriction are the deployer's responsibility unless stated otherwise below.

This repository is **sharable, not deployable as-is**: it is source to adapt, not a turnkey service. No database schema, migrations, SQL, auth, or row-level security (RLS) policies are shipped — the deployer must provide the schemata (`shared_cache`, columns in [docs/DEV.md](docs/DEV.md)) in their own database, plus their own authentication/RLS/access policies.

**`PLACEHOLDER_*` secret variable names are intentional.** The code reads `PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY` (fallback `PLACEHOLDER_APP_SUPABASE_SERVICE_ROLE_KEY`) so no real secret variable name is baked into shared code. Before deploying, substitute your own secret variable names in code and `.env.example`, or set secrets under the placeholder names in your own environment. Do not expect platform-auto-injected names to be picked up unchanged.

## Why

Why not Redis: one less service to run when Postgres is already there, and cache contents stay **queryable SQL** — what is cached, for whom, and until when is a query, not a mystery. For small edge stacks, inspectability beats another black-box service.

## How

Memory + Postgres two-level cache with TTL, tags, project namespacing, and pattern/tag/project/age invalidation (first matching filter wins: keys → pattern → tags → project → older_than_hours).

Trade-off: the in-memory layer is request-scoped on edge runtimes (it does not persist reliably between invocations) and capped at 300s TTL, so the database layer is the real cache; expect Postgres latency, not Redis latency.

## Security model

Uses a service-role key server-side and performs **no caller authentication** in code. Deployed as-is with JWT verification off, anyone who finds the endpoint can set and invalidate entries. Add JWT verification, a gateway, or signed requests, plus rate limiting, before exposing it. Never ship the service-role key to clients. CORS is `*` in code — restrict it.

Secrets come from environment variables only. The `PLACEHOLDER_*` names in code and `.env.example` are deliberate placeholders for the deployer to substitute with their own secret variable names (or to set as-is in their own environment). No keys, project URLs, or tokens are in this repository.

## Documentation

- [docs/USER-API.md](docs/USER-API.md) — endpoints, parameters, responses, curl examples.
- [docs/DEV.md](docs/DEV.md) — structure, environment, tables, deploy, extending.
- [openapi.json](openapi.json) — OpenAPI 3.1 description of the HTTP API.

## Quickstart (deployer)

Sharable, not deployable as-is: you provide the database schemata,
auth, and RLS/access policies — no migrations, SQL, or policies are
shipped. Substitute your own secret variable names for the
`PLACEHOLDER_*` names (or set secrets under those names yourself). Create `shared_cache` with the columns
listed in [docs/DEV.md](docs/DEV.md), set the secrets named in
`.env.example`, then:

```bash
supabase functions deploy cache
curl -X POST "$BASE/cache/set" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{"key":"demo:1","data":{"hello":"world"},"ttl_seconds":3600}'
curl -X POST "$BASE/cache/get" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{"key":"demo:1"}'
```

Authentication, JWT verification, rate limiting, and CORS restriction
are the deployer's responsibility.

## Fork / contact

Want to fork? You're welcome to. Questions or ideas about the project: drop a line through GitHub.

- Project: https://github.com/gassahara/edge-cache
- https://www.stykalabria.site/
