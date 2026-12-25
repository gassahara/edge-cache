# User API reference — edge-cache

Base URL for a Supabase deployment:

```
$BASE = https://<project-ref>.supabase.co/functions/v1
```

Deploy the function under the name `cache`; it routes under `/cache`.

All responses are JSON. Success envelope: `{ "success": true, "data": {}, "meta": { "requestId": "...", "duration": 12, "timestamp": "..." } }`. Error envelope: `{ "success": false, "error": { "message": "...", "code": "...", "details": null }, "meta": {...} }`. `OPTIONS` preflight is handled.

Authentication: No caller authentication in code — whatever your deployment puts in front (JWT verification, gateway, rate limit) is the auth. Examples show an `Authorization` header where a typical Supabase deployment requires it to invoke a function.

---

## cache

### POST `/cache/get`

Body: `key` (required), `useMemory` (default true), `useDatabase`
(default true).
Response `data`: `{data, source:"memory"|"database"}`.
Miss → `404` code `CACHE_MISS`. Missing key → `400`.

```bash
curl -X POST "$BASE/cache/get" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{"key":"demo:1"}'
```

### POST `/cache/set`

Body: `key` (required), `data` (required, any JSON), `ttl_seconds`
(default 2592000 = 30 days), `tags[]`, `project` (default `"shared"`).
In-memory copy is capped at 300s TTL regardless.
Response `data`: `{key, ttl_seconds, expires_at, project}`.
Note: database write failures are logged, not returned — a 200 means the
request was accepted, verify with `get` if durability matters.

```bash
curl -X POST "$BASE/cache/set" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"key":"demo:1","data":{"hello":"world"},"ttl_seconds":3600,"tags":["demo"],"project":"demo"}'
```

### POST `/cache/invalidate`

Body (first matching filter wins, in this order): `keys[]`, `pattern`
(`*` becomes SQL `%`, ILIKE match), `tags[]` (overlap), `project`,
`older_than_hours`. No filter → deletes nothing, returns 0.
Memory entries are only invalidated for explicit `keys`.
Response `data`: `{invalidated, keys (count), pattern, tags}`.
Note: `invalidated` is the database delete count as reported by the
client; treat it as indicative.

```bash
curl -X POST "$BASE/cache/invalidate" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{"tags":["demo"]}'
```

### GET `/cache/stats`

`data: {memory:{entries}, database:{total, by_project:{}, expiring_soon},
timestamp}` (`expiring_soon` = expires within 1 hour).

### GET `/cache/health`

`data: {status:"healthy"|"degraded", version:"1.0.0",
database:"connected"|"error", memory_entries, timestamp}`.

Non-POST on get/set/invalidate → `400 "Use POST for …"`.
Unknown path → `400 VALIDATION_ERROR`.

---
