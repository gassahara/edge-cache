# Developer reference — edge-cache

## Structure

```
README.md                  why/how, security model
LICENSE                    MIT
.env.example               environment variable names only
openapi.json               OpenAPI 3.1 API description
docs/USER-API.md           endpoints, parameters, examples
docs/DEV.md                this file
supabase/functions/
  cache/index.ts
```

Self-contained Deno TypeScript (`std@0.168.0` serve, `@supabase/supabase-js@2` via esm.sh). No `deno.json`. **Sharable, not deployable as-is.** No migrations, SQL, auth, or RLS/access policies are shipped: the deployer provides the database schemata in their own DB, plus authentication/RLS/access policies.

Routing: the function strips `/cache` from the path. Deploy under that name: `supabase functions deploy cache`.

## Environment

`PLACEHOLDER_*` secret variable names are **intentional**: shared code must not bake in real secret variable names. Substitute your own names in code and `.env.example` before deploying, or set secrets under the placeholder names in your own environment. Values never go in the repo:

| `SUPABASE_URL` | Project URL |
| `PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY` | Placeholder — substitute your own secret variable name; server-side only, never ship to clients |
| `PLACEHOLDER_APP_SUPABASE_SERVICE_ROLE_KEY` | Fallback name if the above is unset |

## Tables (deployer-provided schema)

No migrations or SQL are shipped. The deployer creates, in their own
database, `shared_cache` with the columns the code uses: `id`,
`cache_key` (unique), `project`, `data` (JSONB), `tags` (text array),
`created_at`, `expires_at`, `access_count`, `last_accessed_at`.
Indexes, expiry cleanup, RLS/access policies, and auth must be
provided by the deployer in their own database/deployment.

## Deploy

```bash
supabase link --project-ref <ref>
# deployer first: create schemata in your DB, add auth/RLS, substitute PLACEHOLDER_* secret names (see above)
supabase functions deploy cache
supabase functions serve cache   # local run
```

Before exposing: enable JWT verification or a gateway/signed-request check where applicable, add rate limiting, restrict the `*` CORS origin in code to your domains.

## Extending / notes

- **Behaviour notes**: database write failures on `set` are logged, not returned — verify with `get` if durability matters. `invalidate` count is indicative. Memory entries are only invalidated for explicit `keys`.

