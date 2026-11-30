# Decisions

Each decision has what was chosen, why, and what else was considered. Newest entries are at the bottom. Abdullah owns
product and architecture decisions. Entries marked **(Abdullah)** were made or confirmed by him.

---

## D1. Local database for dev and tests: PGlite, Docker before checkpoint 7 (Abdullah)

- **What:** Tests and Docker-less local dev use [PGlite](https://pglite.dev), which is real Postgres compiled to WASM and
  runs in-process through Drizzle's `pglite` driver. Production and `docker compose` use real Postgres through
  `node-postgres`. `DATABASE_URL` picks the driver: `pglite://…` or `postgres://…`.
- **Why:** The build machine has no Docker. PGlite runs the same SQL and the same committed migrations, so tests are
  fast and need no setup.
- **Alternatives:** Install Docker first and test against a container, which blocks progress. SQLite in tests, which
  is a different dialect and would hide Postgres-specific bugs. pg-mem, which has incomplete Postgres support.
- **Follow-up:** At checkpoint 7 the e2e suite also runs against the Docker Postgres (see D11).

## D2. LLM extraction layer: configurable, OpenAI by default (Abdullah)

- **What:** `EXTRACTOR_PROVIDER=openai|gemini|mock|none` with `EXTRACTOR_MODEL`. The default is a small OpenAI model
  with Structured Outputs, validated by a zod schema. If the provider has no key, or the provider is `none`, extraction
  is deterministic only.
- **Why:** The spec asks for "a small, cheap model" but names no provider. A switch lets Vivid Ads pick whichever key
  they already pay for.
- **Alternatives:** Gemini Flash by default. Deterministic only for the MVP.

## D3. Extraction cost counts toward the per-scan cost cap (Abdullah)

- **What:** The scan estimate is the answer-engine calls plus the extraction calls. `scans.actual_cost_usd` is the sum
  of `answers.cost_usd` and `extractions.cost_usd`.
- **Why:** The cap exists to protect the client's budget, so it should cover everything a scan spends.
- **Alternatives:** Cap answer calls only and track extraction separately.

## D4. Repository: local git now, GitHub remote later (Abdullah)

- **What:** `git init` in the project folder, with a commit at each checkpoint. Abdullah adds the GitHub remote.

## D5. Toolchain and versions

- **What:** Every dependency is pinned exactly, using versions checked with `npm view` on 2026-11-30:
  - fastify 5.12.8, @fastify/swagger 9.9.5, @fastify/swagger-ui 6.1.5, fastify-type-provider-zod 7.0.0
  - zod 4.6.7
  - drizzle-orm 0.45.4, drizzle-kit 0.31.11, pg 8.23.1, @electric-sql/pglite 0.6.1
  - @modelcontextprotocol/sdk 1.32.2
  - pino 10.4.0, tldts 7.6.3, p-limit 7.3.3
  - Dev: typescript 6.0.3, vitest 5.1.2, eslint 10.16.0, typescript-eslint 8.74.0, prettier 3.10.1, tsx 4.23.15,
    @types/node 22.20.7
- **zod 4:** The MCP SDK accepts `zod ^3.25 || ^4.0` and fastify-type-provider-zod needs `zod >=4.1.5`, so zod 4 lets
  one set of schemas feed REST, OpenAPI and MCP.
- **TypeScript 6.0.3, not 7.0.2:** The latest TypeScript is 7.0.2, but typescript-eslint 8.74 supports
  `typescript <6.1.0`. Typed lint rules (such as catching un-awaited promises) matter more than the newest compiler.
- **Node:** The target is Node 22 LTS, per the spec: `engines: ">=22"`, the `node:22-alpine` image and an ES2023
  target. The build machine runs Node 24, which is compatible.
- **@types/node 22:** Matches the runtime target, so APIs newer than Node 22 can't be used by accident.

## D6. Mock engine varies between scans (Abdullah)

- **What:** Mock answers are seeded by a hash of question, engine and the brand's scan sequence number (`scans.seq`).
  `MOCK_DRIFT` (0–1, default 0.3) controls the share of answers that change from one scan to the next. Competitor
  domains in mock citations are clearly fake, such as `competitor-one.example`.
- **Why:** Results stay deterministic for tests, while consecutive scans still differ enough to demonstrate
  "change vs previous scan".

## D7. Mock price is configurable (Abdullah)

- **What:** `MOCK_COST_PER_CALL_USD` defaults to 0. The e2e test raises it to prove that `run_scan` refuses a scan
  above `MAX_SCAN_COST_USD`.

## D8. One definition of position: rank among tracked entities (Abdullah asked; chosen here)

- **What:** `brandPosition` and each competitor's `position` are ranks among **tracked entities** (the brand plus its
  configured competitors). 1 means the first tracked entity named. Untracked businesses in the answer are ignored.
  - The LLM layer orders only the entities that deterministic detection found.
  - The deterministic fallback orders them by first occurrence in the text.
- **Why:** The number means the same thing in every extractor mode and over time, so averages are comparable without
  segmenting by method. Ranking untracked names would make "position" depend on which other businesses happened to
  appear, which the engine doesn't know reliably.
- **Auditability:** The layer that produced a rank is recorded in `extractions.extractor_version` (for example
  `1+openai` or `1+deterministic`), so no extra `positionMethod` column is needed.
- **Alternatives:** Store a `positionMethod` column and allow two definitions. Rank among all businesses named, which
  needs entity recognition that isn't reliable.

## D9. Share of voice counts answers, not occurrences (Abdullah)

- **What:** Each entity counts once per answer, mentioned or not. Share of voice = brand-mentioning answers / (brand
  - Σ competitor-mentioning answers). The per-competitor split uses the same unit.
- **Why:** Raw occurrence counts reward long answers that repeat a name. "Was it in the answer?" is what a buyer
  sees.

## D10. Question wording is immutable (Abdullah)

- **What:** Questions can only be created or deactivated. To change the wording, deactivate the old question and
  create a new one. The service has no update-text path, and a test checks this. A partial unique index stops the
  same wording (case-insensitive) being active twice for one brand.
- **Why:** If wording could change, history would compare different questions under one id.

## D11. Final e2e run also against Docker Postgres (Abdullah)

- **What:** At checkpoint 7, `TEST_DATABASE_URL=postgres://…` runs the same e2e suite against the compose
  database, as well as against PGlite. `test/helpers/test-app.ts` already honours `TEST_DATABASE_URL`.

## D12. MCP Streamable HTTP inside Fastify uses `reply.hijack()` (Abdullah)

- **What:** The `/mcp` route calls `reply.hijack()` and hands `request.raw`, `reply.raw` and the already-parsed body to
  the SDK's Streamable HTTP transport, so Fastify doesn't also try to send a response. The e2e test covers it with a
  real HTTP MCP client. (Implemented in step 6.)

## D13. Cut order if time runs short (Abdullah)

1. Swagger UI goes first. The OpenAPI JSON stays at `/docs/json`.
2. Crashed-job lease recovery goes second. Simple retry stays.

The core loop, MCP and docs are never cut.

## D14. Schema additions beyond the spec's starting point

Each addition below supports a spec requirement or one of the "later" features:

- **`scans.seq`** (1, 2, 3… per brand, unique): orders scans for "change vs previous scan" and seeds the mock engine
  (D6).
- **`scans.question_ids`**: the questions this scan asked. Scans stay reproducible and comparable even after
  questions are deactivated.
- **`scans.error`, `scans.created_at`**: the reason for a whole-scan failure, and when the scan was queued (as
  opposed to started).
- **`answers.raw_response`** (full provider JSON): if an adapter's parsing is wrong in live testing, it can be fixed
  and re-run on stored responses without paying for the calls again. This extends "always store the raw answer".
- **`answers.usage`**: normalised token usage, for cost audits.
- **`answers.created_at`, `competitors.created_at`**: timestamps.
- **`questions.deactivated_at`**: when a question was retired.
- **`extractions.cost_usd`**: needed for D3.
- **Unique `(scan_id, question_id, engine, sample_index)` on answers**: makes the scan runner idempotent (a resumed
  scan skips answers it already has) and is the seam for repeated samples.
- **Unique `(answer_id, extractor_version)` on extractions**: extraction can be re-run with a new extractor version
  next to the old result. Metrics read the latest version.
- **`jobs` table**: the database-backed queue the spec asks for (no Redis).

## D15. Money stored as `numeric(12,6)`, read as a JS number

- **What:** All `*_cost_usd` columns are `numeric(12,6)` in Postgres and are read as numbers through Drizzle's
  `mode: 'number'`.
- **Why:** Exact decimals in storage and sums, with no string handling in the code. Six decimals is enough for
  per-token prices.
- **Alternatives:** `double precision`, which has float rounding in sums. Integer micro-dollars, which is exact but
  clumsy for readers and agents.

## D16. Sentiment NULL means "not scored"

- **What:** `extractions.sentiment` is nullable. With no LLM extractor, a mentioned brand gets `NULL` instead of a
  guessed `neutral`. Metrics show these answers as a separate "unscored" bucket. `not_mentioned` is still set
  deterministically when the brand is absent.
- **Why:** Writing `neutral` when nothing was scored would quietly distort the sentiment breakdown.

## D17. Foreign keys without cascade

- **What:** Every foreign key is `ON DELETE NO ACTION`.
- **Why:** Nothing is hard-deleted in the MVP (questions are deactivated, history is kept). A cascade could wipe
  scan history by accident.

## D18. Names are unique case-insensitively

- **What:** Brand names are unique across the engine, and competitor names are unique per brand, both by
  `lower(name)`.
- **Why:** Agents retrying `create_brand` should get a clear conflict, not duplicates.

## D19. Migrations run on start by default

- **What:** `MIGRATE_ON_START=true` applies committed migrations when the server boots. `npm run migrate` /
  `node dist/cli/migrate.js` runs them on their own.
- **Why:** `docker compose up` works from a fresh clone with no extra step.
- **Caveat:** If several app replicas start at once, set `MIGRATE_ON_START=false` and run migrations as a separate
  deploy step.

## D20. Auth details

- **What:** The bearer key is compared by SHA-256 digest with `timingSafeEqual`. `API_KEY` must be at least 16
  characters.
- **Public routes:** `/health` (for Docker and load-balancer health checks) and `/docs` (the OpenAPI spec and UI,
  which contain no data). Everything else, including `/mcp`, needs the key.
- **Open question:** Making `/docs` public is a judgement call. It can be put behind the key in one line in
  `src/api/auth.ts` if Abdullah prefers.

## D21. CLI entry points live in `src/cli/`

- **What:** Runnable scripts (`migrate`, and later `mcp-stdio`, `smoke`, `seed-example`) live under `src/cli/` instead
  of a root `scripts/` folder.
- **Why:** They compile into `dist/`, so they run inside the production Docker image with plain `node` and no `tsx`.

## D22. Type-aware linting

- **What:** ESLint 10 flat config with `typescript-eslint` `recommendedTypeChecked`, plus Prettier for formatting.
  `npm run lint` runs both.
- **Why:** Type-aware rules catch un-awaited promises and unsafe `any`, the bugs most likely to hurt a background
  worker.
