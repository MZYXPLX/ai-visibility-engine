# AI Visibility Engine

Measures how visible a brand is in AI answer engines (ChatGPT, Gemini, Perplexity): whether the brand is mentioned,
how high, which competitors appear instead, which sites are cited, and the tone toward the brand. Exposed through a
REST API and an MCP server for AI agents.

> **Status:** under construction. Steps 1–5 of 7 are done (schema; engine adapters; extraction and metrics; scan runner, job queue and cost cap; REST API with OpenAPI). Full setup
> and agent docs arrive in step 7. The build spec is in [CLAUDE.md](CLAUDE.md), and design decisions are in
> [DECISIONS.md](DECISIONS.md).

## Quick start (no Docker)

```bash
npm install
cp .env.example .env        # set API_KEY (16+ chars); DATABASE_URL defaults to embedded PGlite
npm run dev                 # http://localhost:3000/health, OpenAPI at /docs
```

## Quick start (Docker)

```bash
cp .env.example .env        # set API_KEY
docker compose up --build
```

## REST API (preview)

Every route is under `/v1` and needs `Authorization: Bearer <API_KEY>`. The full spec, with every input and output
schema, is at `/docs` (`/docs/json` for the raw OpenAPI document). A scan with the mock engine (`ENGINES=mock`):

```bash
KEY="Authorization: Bearer $API_KEY"
curl -s -X POST localhost:3000/v1/brands -H "$KEY" -H 'Content-Type: application/json' \
  -d '{"name":"Vivid Ads","domains":["vividads.com.au"],"competitors":[{"name":"Competitor One"}]}'
curl -s -X POST localhost:3000/v1/brands/<brandId>/questions -H "$KEY" -H 'Content-Type: application/json' \
  -d '{"questions":["Who does the best banner printing in Melbourne?"]}'
curl -s -X POST localhost:3000/v1/scans/estimate -H "$KEY" -H 'Content-Type: application/json' -d '{"brandId":"<brandId>"}'
curl -s -X POST localhost:3000/v1/scans -H "$KEY" -H 'Content-Type: application/json' -d '{"brandId":"<brandId>"}'
curl -s localhost:3000/v1/scans/<scanId> -H "$KEY"              # poll until completed | partial | failed
curl -s localhost:3000/v1/brands/<brandId>/metrics -H "$KEY"
curl -s "localhost:3000/v1/brands/<brandId>/sources?limit=10" -H "$KEY"
```

Errors always look like `{ "error": { "code", "message", "details"? } }`.

## Scripts

| Command               | What it does                                                |
| --------------------- | ----------------------------------------------------------- |
| `npm run dev`         | Run the server with reload (tsx)                            |
| `npm run build`       | Compile to `dist/`                                          |
| `npm start`           | Run the compiled server                                     |
| `npm run migrate`     | Apply committed migrations                                  |
| `npm run db:generate` | Generate a migration after changing `src/db/schema.ts`      |
| `npm run lint`        | ESLint (type-aware) + Prettier check                        |
| `npm run typecheck`   | `tsc --noEmit`                                              |
| `npm test`            | Vitest (PGlite in memory; `TEST_DATABASE_URL` for Postgres) |
