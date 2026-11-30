# AI Visibility Engine

Measures how visible a brand is in AI answer engines (ChatGPT, Gemini, Perplexity): whether the brand is mentioned,
how high, which competitors appear instead, which sites are cited, and the tone toward the brand. Exposed through a
REST API and an MCP server for AI agents.

> **Status:** under construction. Steps 1–6 of 7 are done (schema; engine adapters; extraction and metrics; scan runner, job queue and cost cap; REST API with OpenAPI; MCP server). Full setup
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

## Connect an agent over MCP (preview)

The MCP server offers 12 tools, the same operations as the REST API: `list_brands`, `create_brand`, `get_brand`,
`add_competitors`, `add_questions`, `list_questions`, `deactivate_question`, `estimate_scan_cost`, `run_scan`,
`get_scan_status`, `get_metrics` and `get_cited_sources`. Each result is a one-line summary followed by the JSON.

To try it with no provider keys, set `ENGINES=mock` and `EXTRACTOR_PROVIDER=mock` in `.env`.

**Streamable HTTP** (primary): start the server (`npm run dev`, or `docker compose up`), then add it to Claude Code
with the `API_KEY` from `.env`:

```bash
claude mcp add --transport http ai-visibility http://localhost:3000/mcp --header "Authorization: Bearer <API_KEY>"
```

**stdio** (local agents; no key, no server needed). Build once with `npm run build`, then:

```bash
claude mcp add --env ENGINES=mock --env EXTRACTOR_PROVIDER=mock --env DATABASE_URL=pglite://./data/pglite-stdio \
  --transport stdio ai-visibility-stdio -- node /path/to/ai-visibility-engine/dist/cli/mcp-stdio.js
```

The stdio server runs its own scan worker and reads `.env` from the repository root. With PGlite, give it its own data
directory (as above): two processes must never open the same PGlite directory. With Postgres, both transports can
share one database. Check the connection with `claude mcp list`, or `/mcp` inside Claude Code.

## Scripts

| Command               | What it does                                                                  |
| --------------------- | ----------------------------------------------------------------------------- |
| `npm run dev`         | Run the server with reload (tsx)                                              |
| `npm run build`       | Compile to `dist/`                                                            |
| `npm start`           | Run the compiled server                                                       |
| `npm run migrate`     | Apply committed migrations                                                    |
| `npm run db:generate` | Generate a migration after changing `src/db/schema.ts`                        |
| `npm run mcp:stdio`   | MCP over stdio from source (use `npm run --silent` when an agent launches it) |
| `npm run lint`        | ESLint (type-aware) + Prettier check                                          |
| `npm run typecheck`   | `tsc --noEmit`                                                                |
| `npm test`            | Vitest (PGlite in memory; `TEST_DATABASE_URL` for Postgres)                   |
