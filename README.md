# AI Visibility Engine

Measures how visible a brand is in AI answer engines (ChatGPT, Gemini, Perplexity). Given a brand, its competitors
and a set of buyer questions, it asks the engines those questions with web search on, stores every answer, and
reports:

- **Is the brand mentioned, and how high?** Mention rate and average position.
- **Which competitors appear instead?** Share of voice.
- **Which websites does the AI cite, and is the brand's own site among them?** Citation rate and top cited domains.
- **What is the tone toward the brand?** Sentiment breakdown.
- **What changed since the last scan?**

It is a backend for AI agents and other systems: a REST API (with an OpenAPI spec) and an MCP server, over one
Postgres database. It is multi-brand; nothing is hard-coded to one business. There is no UI.

| Read next                                    | For                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| [docs/handover.md](docs/handover.md)         | What was and wasn't verified, the first live test, running costs       |
| [docs/agents.md](docs/agents.md)             | The agent workflow with example tool calls and responses               |
| [docs/metrics.md](docs/metrics.md)           | What each metric means, and its limits                                 |
| [docs/architecture.md](docs/architecture.md) | Modules, and how a scan flows through them                             |
| [docs/extending.md](docs/extending.md)       | Adding a provider, a tool, a metric, or a "later" feature (start here) |
| [DECISIONS.md](DECISIONS.md)                 | Every design decision, with the reasons and alternatives               |

> **Live provider calls have not been tested yet.** The OpenAI, Gemini and Perplexity adapters were built from the
> providers' official docs and tested against fixtures; run `npm run smoke` with real keys first. See
> [docs/handover.md](docs/handover.md).

## Quick start with Docker

Needs Docker with Compose. This starts the app and Postgres; migrations run automatically.

```bash
git clone <repo-url> ai-visibility-engine && cd ai-visibility-engine
cp .env.example .env
# Edit .env: set API_KEY (16+ characters) and the provider keys you have.
# To try it with no keys at all, also set ENGINES=mock and EXTRACTOR_PROVIDER=mock.
docker compose up --build -d
curl -s localhost:3000/health          # {"status":"ok","db":"ok"}
```

Load the example brand (Vivid Ads with placeholder competitors and 10 sample questions):

```bash
docker compose exec app node dist/cli/seed-example.js
```

Useful commands:

```bash
docker compose logs -f app                       # structured JSON logs
docker compose exec app node dist/cli/smoke.js   # live smoke test with the container's keys
docker compose down                              # stop (add -v to delete the database volume)
```

Generate an API key with `node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"`. The compose file
overrides `DATABASE_URL` to use its own Postgres, exposed on `127.0.0.1:5432` for tests. Change the ports with
`APP_PORT` and `POSTGRES_PORT`, and the database credentials with `POSTGRES_USER`, `POSTGRES_PASSWORD` and
`POSTGRES_DB`.

## Quick start without Docker

Needs Node.js 22 or later. The database is PGlite (real Postgres compiled to WebAssembly), saved in `./data/`.

```bash
npm ci
cp .env.example .env      # set API_KEY; for no keys: ENGINES=mock and EXTRACTOR_PROVIDER=mock
npm run seed:example      # optional: the example brand
npm run dev               # http://localhost:3000/health, OpenAPI at http://localhost:3000/docs
```

PGlite is single-process: stop `npm run dev` before running `npm run seed:example` or `npm run migrate` on the
same `./data/pglite` folder. To use a real Postgres instead, set `DATABASE_URL=postgres://user:pass@host:5432/db`.

## Migrations

Migrations are committed SQL in `drizzle/` and apply automatically on start (`MIGRATE_ON_START=true`). To run them on
their own (for example as a deploy step with several app replicas, then set `MIGRATE_ON_START=false`):

```bash
npm run migrate                                  # from source
docker compose exec app node dist/cli/migrate.js # in the container
```

After changing `src/db/schema.ts`, run `npm run db:generate`, review the new SQL file and commit it.

## Configuration

All configuration is environment variables, validated at startup. An invalid value stops the server with a message
naming the variable. [`.env.example`](.env.example) lists every variable with a comment; the main ones:

| Variable                                                 | Default                       | Purpose                                                                         |
| -------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------- |
| `API_KEY`                                                | (required)                    | Bearer key for REST and MCP over HTTP. 16+ characters.                          |
| `DATABASE_URL`                                           | `pglite://./data/pglite`      | `postgres://…` or `pglite://…`. Compose sets its own.                           |
| `PORT`, `HOST`                                           | `3000`, `0.0.0.0`             | Where the HTTP server listens.                                                  |
| `LOG_LEVEL`                                              | `info`                        | pino level. Secrets are always redacted.                                        |
| `ENGINES`                                                | `openai,gemini,perplexity`    | Engines to use. `mock` needs no key. An engine with no key is unavailable.      |
| `OPENAI_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY` | (empty)                       | Provider keys.                                                                  |
| `OPENAI_MODEL`, `GEMINI_MODEL`, `PERPLEXITY_MODEL`       | (from pricing file)           | Model overrides; the model must be priced in `config/pricing.json`.             |
| `OPENAI_SEARCH_MODE`                                     | `auto`                        | `required` forces a web search on every OpenAI question.                        |
| `EXTRACTOR_PROVIDER`, `EXTRACTOR_MODEL`                  | `openai`, (from pricing file) | LLM layer for position order and sentiment: `openai`, `gemini`, `mock`, `none`. |
| `MAX_SCAN_COST_USD`                                      | `15`                          | `run_scan` refuses a scan whose estimate is above this.                         |
| `DOCS_ENABLED`                                           | on, off in production         | Serve the OpenAPI UI at `/docs`.                                                |
| `WORKER_ENABLED`                                         | `true`                        | Run the scan worker in this process.                                            |
| `MIGRATE_ON_START`                                       | `true`                        | Apply migrations when the server starts.                                        |
| `PRICING_FILE`                                           | `config/pricing.json`         | Prices, default models and estimate assumptions.                                |

Timeouts, retries, per-provider concurrency, worker and mock-engine settings are also in `.env.example`.

**Models and prices** are configuration: [`config/pricing.json`](config/pricing.json) holds each engine's default
model, its prices (from the providers' pricing pages, as of 2026-11-30) and the assumptions behind cost estimates.
A 50-question scan on all three engines is estimated at about $12.44; see
[docs/handover.md](docs/handover.md#running-costs).

## REST API

Every route is under `/v1` and needs `Authorization: Bearer <API_KEY>`. `GET /health` is public. The OpenAPI spec,
with every input and output schema, is at `/docs` (`/docs/json` for the raw document) when docs are enabled.

| Method and path                                             | Operation             |
| ----------------------------------------------------------- | --------------------- |
| `GET /v1/engines`                                           | `list_engines`        |
| `GET /v1/brands`                                            | `list_brands`         |
| `POST /v1/brands`                                           | `create_brand`        |
| `GET /v1/brands/:brandId`                                   | `get_brand`           |
| `POST /v1/brands/:brandId/competitors`                      | `add_competitors`     |
| `GET /v1/brands/:brandId/questions`                         | `list_questions`      |
| `POST /v1/brands/:brandId/questions`                        | `add_questions`       |
| `POST /v1/brands/:brandId/questions/:questionId/deactivate` | `deactivate_question` |
| `POST /v1/scans/estimate`                                   | `estimate_scan_cost`  |
| `POST /v1/scans`                                            | `run_scan`            |
| `GET /v1/scans/:scanId`                                     | `get_scan_status`     |
| `GET /v1/brands/:brandId/metrics`                           | `get_metrics`         |
| `GET /v1/brands/:brandId/sources`                           | `get_cited_sources`   |

A full scan with curl (set `API_KEY` in your shell first):

```bash
H="Authorization: Bearer $API_KEY"; J='Content-Type: application/json'
curl -s -X POST localhost:3000/v1/brands -H "$H" -H "$J" \
  -d '{"name":"Vivid Ads","domains":["vividads.com.au"],"competitors":[{"name":"Competitor One","domains":["competitor-one.example"]}]}'
# → {"brand":{"id":"<brandId>",…},"competitors":[…]}
curl -s -X POST localhost:3000/v1/brands/<brandId>/questions -H "$H" -H "$J" \
  -d '{"questions":["Who does the best banner printing in Melbourne?"]}'
curl -s -X POST localhost:3000/v1/scans/estimate -H "$H" -H "$J" -d '{"brandId":"<brandId>"}'
curl -s -X POST localhost:3000/v1/scans -H "$H" -H "$J" -d '{"brandId":"<brandId>"}'   # → 202 {"scanId":…}
curl -s localhost:3000/v1/scans/<scanId> -H "$H"          # poll until completed | partial | failed
curl -s localhost:3000/v1/brands/<brandId>/metrics -H "$H"
curl -s "localhost:3000/v1/brands/<brandId>/sources?limit=10" -H "$H"
```

The same in PowerShell:

```powershell
$h = @{ Authorization = "Bearer $env:API_KEY" }
$brand = Invoke-RestMethod http://localhost:3000/v1/brands -Method Post -Headers $h -ContentType 'application/json' -Body '{"name":"Vivid Ads","domains":["vividads.com.au"]}'
Invoke-RestMethod "http://localhost:3000/v1/brands/$($brand.brand.id)/metrics" -Headers $h | ConvertTo-Json -Depth 10
```

Errors always look like `{ "error": { "code", "message", "details"? } }`; the codes are listed in
[docs/agents.md](docs/agents.md#errors).

## Connect an agent over MCP

The MCP server offers 13 tools, the same operations as the REST API: `list_engines`, `list_brands`, `create_brand`, `get_brand`,
`add_competitors`, `add_questions`, `list_questions`, `deactivate_question`, `estimate_scan_cost`, `run_scan`,
`get_scan_status`, `get_metrics` and `get_cited_sources`. Each result is a one-line summary followed by compact
JSON. The recommended workflow is in [docs/agents.md](docs/agents.md).

To try it with no provider keys, set `ENGINES=mock` and `EXTRACTOR_PROVIDER=mock` in `.env`.

### Streamable HTTP (primary)

The server (`npm run dev` or `docker compose up`) serves MCP at `/mcp`, with the same bearer key as REST.

Claude Code:

```bash
claude mcp add --transport http ai-visibility http://localhost:3000/mcp --header "Authorization: Bearer <API_KEY>"
```

Other clients that take a JSON config (for example a project `.mcp.json`):

```json
{
  "mcpServers": {
    "ai-visibility": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer <API_KEY>" }
    }
  }
}
```

### stdio (local agents)

The agent starts the engine itself; no server, port or API key is needed. Build once with `npm run build`, then:

```bash
claude mcp add --env ENGINES=mock --env EXTRACTOR_PROVIDER=mock --env DATABASE_URL=pglite://./data/pglite-stdio \
  --transport stdio ai-visibility-stdio -- node /path/to/ai-visibility-engine/dist/cli/mcp-stdio.js
```

```json
{
  "mcpServers": {
    "ai-visibility-stdio": {
      "command": "node",
      "args": ["/path/to/ai-visibility-engine/dist/cli/mcp-stdio.js"],
      "env": { "DATABASE_URL": "pglite://./data/pglite-stdio" }
    }
  }
}
```

The stdio server runs its own scan worker and reads `.env` from the repository root. Launch it with `node`, not
`npm run` (npm prints a banner on stdout, which breaks the protocol). With PGlite, give it its own data directory
(as above): two processes must never open the same PGlite folder. With Postgres, both transports can share one
database. Check the connection with `claude mcp list`, or `/mcp` inside Claude Code.

## Scripts

| Command                | What it does                                                                  |
| ---------------------- | ----------------------------------------------------------------------------- |
| `npm run dev`          | Run the server with reload (tsx)                                              |
| `npm run build`        | Compile to `dist/`                                                            |
| `npm start`            | Run the compiled server                                                       |
| `npm run migrate`      | Apply committed migrations                                                    |
| `npm run db:generate`  | Generate a migration after changing `src/db/schema.ts`                        |
| `npm run seed:example` | Load `examples/vivid-ads.json` (or `-- path/to/file.json`); safe to run again |
| `npm run smoke`        | Live smoke test: one question per configured engine (**spends real money**)   |
| `npm run mcp:stdio`    | MCP over stdio from source (use `npm run --silent` when an agent launches it) |
| `npm run lint`         | ESLint (type-aware) + Prettier check                                          |
| `npm run typecheck`    | `tsc --noEmit`                                                                |
| `npm test`             | Vitest, on in-memory PGlite. No network calls, no paid APIs                   |

To run the tests against a real Postgres (for example the compose database), set
`TEST_DATABASE_URL=postgres://visibility:visibility@127.0.0.1:5432/visibility`. Each test app creates and drops its
own temporary database there.

## Setting up a brand

[`examples/vivid-ads.json`](examples/vivid-ads.json) is a complete setup file: the brand (name, domains, country),
competitors and buyer questions. Its competitors and questions are **placeholders**: replace them with the real list
before the first real scan. Copy it for another brand and load it with
`npm run seed:example -- path/to/brand.json`, or set brands up through the API or MCP.

Tips (more in [docs/metrics.md](docs/metrics.md)):

- Put every website the brand owns in `domains`; that decides "cited".
- Avoid generic single-word aliases ("Vivid" would match "vivid colours"). Use `caseSensitive: true` if needed.
- Write questions the way a buyer asks an AI assistant, with the location in the wording ("in Melbourne").
- Question wording can't be edited, only deactivated and replaced, so history stays comparable.

## Project layout

```
src/
  api/          Fastify server, auth, REST routes (/v1), health
  mcp/          MCP server (tools) and the Streamable HTTP transport
  operations/   One file per operation: description, example, zod input/output
  schemas/      Shared zod schemas
  services/     Business logic: brands, questions, scans, metrics, sources
  scans/        Scan runner and job handler
  queue/        Database-backed job queue and worker
  engines/      Answer-engine adapters (openai, gemini, perplexity, mock), pricing, HTTP retries
  extraction/   Deterministic detection, URL normalisation, LLM judge
  metrics/      Pure metrics maths
  db/           Drizzle schema and connection
  config/       Environment validation
  seed/         Brand setup file loader
  cli/          migrate, smoke, seed-example, mcp-stdio
drizzle/        Committed SQL migrations
config/         pricing.json
examples/       vivid-ads.json
test/           unit, adapters (fixtures), e2e
docs/           agents, architecture, extending, handover, metrics
```

Out of scope by design: dashboards or any UI, and integrations with Shopify, Google Analytics, Search Console, Yotpo,
Google Business Profile or Merchant Center. Those belong to the systems that call this engine.
