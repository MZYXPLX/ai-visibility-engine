# Architecture

One Node.js process serves the REST API, the MCP server (over HTTP) and the scan worker, on top of one Postgres
database. There is no Redis, no separate queue service and no UI. Design decisions, with the reasons and the
alternatives, are numbered in [DECISIONS.md](../DECISIONS.md) (D1, D2 …) and referenced below.

```
            REST /v1  ─┐                          ┌─ answer engines (OpenAI, Gemini, Perplexity, mock)
 agents ─┬─ MCP  /mcp ─┼─► operations ─► services ─┤
         └─ MCP stdio ─┘   (zod in/out)   (logic)  └─ Postgres (Drizzle) ◄── job queue ◄── worker ─► scan runner
```

## Layers

Each layer only calls the one below it. Requests flow top to bottom.

| Layer          | Folder                     | Responsibility                                                                                 |
| -------------- | -------------------------- | ---------------------------------------------------------------------------------------------- |
| Entry points   | `src/main.ts`, `src/cli/`  | Start the server, the stdio MCP server, migrations, the smoke test and the example seed.       |
| Transports     | `src/api/`, `src/mcp/`     | Map HTTP routes and MCP tools onto operations. Auth. No business logic.                        |
| Operations     | `src/operations/`          | One file per operation: name, agent-facing description, example, zod input and output (D54).   |
| Schemas        | `src/schemas/`             | Shared zod schemas for operation inputs and outputs.                                           |
| Services       | `src/services/`            | Business rules: brands, questions, scans, metrics loading, cited sources.                      |
| Scan execution | `src/scans/`, `src/queue/` | The database job queue, the worker, and the scan runner that asks, stores and extracts.        |
| Engines        | `src/engines/`             | One adapter per provider behind the `AnswerEngine` interface, plus pricing and HTTP retries.   |
| Extraction     | `src/extraction/`          | Deterministic detection, URL normalisation and the optional LLM judge.                         |
| Metrics maths  | `src/metrics/`             | Pure functions from answers and extractions to the metrics. No database.                       |
| Data           | `src/db/`, `drizzle/`      | Drizzle schema, connection factory (Postgres or PGlite) and committed SQL migrations.          |
| Config         | `src/config/`, `config/`   | Environment validation (zod) and `config/pricing.json` (models, prices, estimate assumptions). |

`src/context.ts` builds an `AppContext` (env, db, logger, pricing, engines, extractor, events) once at startup and
passes it down explicitly. There are no module-level singletons, so each test builds its own isolated app.

## One operation, two interfaces

Every operation is defined once in `src/operations/<name>.ts` (D54). From that one definition:

- `src/api/routes/v1.ts` registers a REST route. Fastify validates the input and serialises the output with the
  operation's zod schemas, and `@fastify/swagger` turns the same schemas into the OpenAPI document at `/docs`.
- `src/mcp/server.ts` registers an MCP tool with the same name, description, example and input schema. The
  result is the operation's one-line `summarize` plus the output JSON, encoded through the same output schema
  (D59).

So REST, OpenAPI and MCP can't drift apart: a test compares the MCP and REST JSON for the same call.

| Operation             | Method and path                                             | Reads only |
| --------------------- | ----------------------------------------------------------- | ---------- |
| `list_engines`        | `GET /v1/engines`                                           | yes        |
| `list_brands`         | `GET /v1/brands`                                            | yes        |
| `create_brand`        | `POST /v1/brands`                                           |            |
| `get_brand`           | `GET /v1/brands/:brandId`                                   | yes        |
| `add_competitors`     | `POST /v1/brands/:brandId/competitors`                      |            |
| `add_questions`       | `POST /v1/brands/:brandId/questions`                        |            |
| `list_questions`      | `GET /v1/brands/:brandId/questions`                         | yes        |
| `deactivate_question` | `POST /v1/brands/:brandId/questions/:questionId/deactivate` |            |
| `estimate_scan_cost`  | `POST /v1/scans/estimate`                                   | yes        |
| `run_scan`            | `POST /v1/scans`                                            |            |
| `get_scan_status`     | `GET /v1/scans/:scanId`                                     | yes        |
| `get_metrics`         | `GET /v1/brands/:brandId/metrics`                           | yes        |
| `get_cited_sources`   | `GET /v1/brands/:brandId/sources`                           | yes        |

Plus `GET /health` (public; checks the database) and `/docs` (public OpenAPI UI and `/docs/json`, off by default in
production, D37). Everything else, including `/mcp`, needs `Authorization: Bearer <API_KEY>` (D20).

## How a scan flows

1. **`run_scan`** (`src/services/scans.ts`) checks the brand, resolves the engines (default: every available
   one) and the questions (default: every active one), and computes the cost estimate. If the estimate is above
   `MAX_SCAN_COST_USD`, it refuses with `cost_cap_exceeded` and nothing is written (D48).
2. In **one transaction** it allocates the brand's next scan number (`seq`, under an advisory lock), inserts the
   scan as `queued` with a snapshot of the question ids, and inserts a `scan.run` job (D49). It returns the
   `scanId` at once.
3. The **worker** (`src/queue/worker.ts`) polls the `jobs` table and claims the oldest due job with
   `FOR UPDATE SKIP LOCKED`, so several processes can share a database safely. It renews a lease while the job runs;
   a job whose lease expires (a crashed process) is claimed again. A job that throws is retried with backoff, up
   to `JOB_MAX_ATTEMPTS`, then the scan is marked `failed` (D50).
4. The **scan runner** (`src/scans/runner.ts`) marks the scan `running` and works through every (question ×
   engine) pair that has no answer yet, so a resumed scan never pays twice (D51):
   - Each engine has a per-scan queue as wide as the provider's concurrency limit. Right before each call, the
     runner checks what the scan has already spent. At the cap, remaining calls are recorded as skipped
     (`skip_reason = 'cost_cap'`) instead of being made (D53).
   - **Ask:** the adapter (`src/engines/<provider>/`) sends the question verbatim with web search on (D29),
     retries 429, 5xx and timeouts with backoff (D31), and returns a `RawAnswer`: text, citations, model, search
     queries, token usage, cost, and the full provider response.
   - **Store:** one `answers` row per call. A failed call is stored with its `error` and never stops the scan.
   - **Extract:** `src/extraction/extract.ts` runs deterministic detection (brand and competitors by name, alias
     and domain; cited domains normalised to registrable domains), then the optional LLM judge for position
     order and sentiment (D42). Detection always decides "mentioned" and "cited". One `extractions` row per
     answer, tagged with `extractor_version`.
5. **Finish:** the status is `completed`, `partial` or `failed`; `actual_cost_usd` is the sum of answer and
   extraction costs. The runner emits `scan.finished` on `ctx.events`, the seam for webhooks.
6. **Metrics** are computed on read: `src/services/metrics.ts` loads the scan's answers with their newest
   extraction and applies the filters, and `src/metrics/compute.ts` does the maths. Nothing is precomputed, so
   re-running extraction with a better extractor updates every metric.

## Data model

Defined in `src/db/schema.ts`; every change is a committed migration in `drizzle/`.

| Table         | Holds                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `brands`      | Name, aliases, domains, country, language. Names unique case-insensitively.                                   |
| `competitors` | Per brand: name, aliases, domains.                                                                            |
| `questions`   | Per brand: wording (immutable, D10), category, tags, active. Never hard-deleted.                              |
| `scans`       | Per brand: `seq`, status, `stop_reason`, engines, question id snapshot, estimated and actual cost, timings.   |
| `answers`     | Per scan × question × engine × sample: raw text, citations, search queries, usage, cost, error, raw response. |
| `extractions` | Per answer and extractor version: mentioned, position, cited, sentiment, competitors, cited domains.          |
| `jobs`        | The queue: type, payload, status, attempts, run-after time, lock time, last error.                            |

Raw answers and full provider responses are always kept, so extraction (and even adapter parsing) can be improved
and re-run later without paying for new AI calls. Foreign keys never cascade (D17).

## Where each responsibility lives

| If you need to change…                     | Look in                                                                |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| How a provider is called or parsed         | `src/engines/<provider>/index.ts` and `parse.ts`                       |
| Models, prices, estimate assumptions       | `config/pricing.json`                                                  |
| Retries, timeouts, backoff                 | `src/engines/http.ts`                                                  |
| Which engines are available, concurrency   | `src/engines/registry.ts`                                              |
| Mention and citation detection             | `src/extraction/detect.ts`, `src/extraction/domains.ts`                |
| LLM judge (prompt, providers, merge rules) | `src/extraction/llm/`, `src/extraction/extract.ts`                     |
| A metric's maths                           | `src/metrics/compute.ts` (definitions in `docs/metrics.md`)            |
| Metric filters and scan selection          | `src/services/metrics.ts`                                              |
| Cost cap and estimates                     | `src/services/scans.ts`, plus the spend guard in `src/scans/runner.ts` |
| Job retries and leases                     | `src/queue/worker.ts`, `src/queue/jobs.ts`                             |
| Auth                                       | `src/api/auth.ts`                                                      |
| Environment variables                      | `src/config/env.ts` and `.env.example`                                 |
| Log redaction                              | `src/logger.ts`                                                        |

## Databases

`DATABASE_URL` picks the driver (`src/db/client.ts`, D1):

- `postgres://…`: node-postgres. Production and `docker compose`.
- `pglite://./data/pglite`: PGlite, real Postgres compiled to WebAssembly, running in-process and saved to a
  folder. For local development without Docker. Single-process only: two processes must never open the same
  folder.
- `pglite://memory`: in-memory PGlite. The test suite uses this by default; `TEST_DATABASE_URL` points the same
  tests at a real Postgres.

Both run the same committed migrations, which apply on start by default (`MIGRATE_ON_START`, D19).

## Process model

`node dist/main.js` runs the HTTP server (REST, `/mcp`, `/health`, `/docs`) and the worker in one process.
To scale, run more processes against the same Postgres: the queue's `SKIP LOCKED` claim keeps them from running a
scan twice. `WORKER_ENABLED=false` makes an API-only process, and with several replicas set
`MIGRATE_ON_START=false` and run migrations as a deploy step. On SIGTERM the worker stops claiming jobs and lets the
current scan finish its in-flight calls; an interrupted scan resumes where it stopped.

`node dist/cli/mcp-stdio.js` is the MCP server over stdio for local agents. It runs its own worker and logs to
stderr, because stdout carries only MCP messages (D60).

## Logging and secrets

pino writes structured JSON logs. API keys, bearer tokens and `DATABASE_URL` are redacted by path
(`src/logger.ts`), and provider keys are only ever sent in request headers. Each scan's log lines carry its
`scanId`.
