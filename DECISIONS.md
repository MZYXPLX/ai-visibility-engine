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
- **Resolved:** see D37. `/docs` is public when enabled, and off by default in production.

## D21. CLI entry points live in `src/cli/`

- **What:** Runnable scripts (`migrate`, and later `mcp-stdio`, `smoke`, `seed-example`) live under `src/cli/` instead
  of a root `scripts/` folder.
- **Why:** They compile into `dist/`, so they run inside the production Docker image with plain `node` and no `tsx`.

## D22. Type-aware linting

- **What:** ESLint 10 flat config with `typescript-eslint` `recommendedTypeChecked`, plus Prettier for formatting.
  `npm run lint` runs both.
- **Why:** Type-aware rules catch un-awaited promises and unsafe `any`, the bugs most likely to hurt a background
  worker.

## D23. Provider documentation used for the adapters (read 2026-11-30)

No page showed a "last updated" date, so the access date is recorded instead. `platform.openai.com` and
`ai.google.dev` now redirect to `developers.openai.com` and `aistudio.google.com`, and the redirected pages were read.

- **OpenAI:**
  - [Web search guide](https://developers.openai.com/api/docs/guides/tools-web-search)
  - [Responses create reference](https://developers.openai.com/api/reference/resources/responses/methods/create)
  - [Pricing](https://developers.openai.com/api/docs/pricing)
  - [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
  - [Error codes](https://developers.openai.com/api/docs/guides/error-codes)
  - [Rate limits](https://developers.openai.com/api/docs/guides/rate-limits)
- **Gemini:**
  - [Grounding with Google Search](https://ai.google.dev/gemini-api/docs/google-search) (generateContent tab)
  - [generateContent reference](https://ai.google.dev/api/generate-content)
  - [Models](https://ai.google.dev/gemini-api/docs/models)
  - [Pricing](https://ai.google.dev/gemini-api/docs/pricing)
  - [Structured output](https://ai.google.dev/gemini-api/docs/structured-output)
  - [Troubleshooting](https://ai.google.dev/gemini-api/docs/troubleshooting)
- **Perplexity:**
  - [Overview](https://docs.perplexity.ai/getting-started/overview)
  - [Agent API quickstart](https://docs.perplexity.ai/docs/agent-api/quickstart.md)
  - [Agent API reference](https://docs.perplexity.ai/api-reference/agent-post.md)
  - [Web search tool](https://docs.perplexity.ai/docs/agent-api/tools/web-search.md)
  - [Migrate from Sonar](https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/how-to.md)
  - [Models](https://docs.perplexity.ai/getting-started/models)
  - [Pricing](https://docs.perplexity.ai/getting-started/pricing)
  - [Rate limits](https://docs.perplexity.ai/docs/admin/rate-limits-usage-tiers.md)
  - [Changelog](https://docs.perplexity.ai/changelog)

## D24. OpenAI adapter: Responses API + `web_search`

- **Request:** `POST https://api.openai.com/v1/responses` with `tools: [{ type: "web_search", user_location: { type:
"approximate", country } }]` and `store: false`. The question is sent as-is, with no system prompt (see D29).
- **Tool:** `web_search`, which the guide names for new integrations. `web_search_preview` is legacy.
- **Location:** set because the reference says location otherwise defaults to the United States.
- **`tool_choice`:** configurable, `auto` by default. **Resolved in D35.**
- **`store: false`:** OpenAI keeps no copy of the response. We keep our own in `answers.raw_response`.
- **Citations:** the `url_citation` annotations on the answer text (the sources the answer shows), de-duplicated by
  URL. `web_search_call.action.sources` (everything retrieved) is not requested.
- **Cost:** `input_tokens` × input price + `output_tokens` × output price + `tool_usage.web_search.num_requests` ×
  $0.01. When `tool_usage` is omitted, the adapter counts `search` actions instead. The cached-input discount is
  ignored, which is conservative.
- **Final 429s:** `insufficient_quota` and the billing, spend or usage-limit codes are not retried, as the
  error-codes guide advises.
- **Default model: `gpt-6.2-astra`.** It is the only model the web search guide names, and it costs $8 / $40 per 1M
  tokens. `gpt-6.2-sol` ($2 / $10) is cheaper, but the guide doesn't say it supports web search. **Resolved in D34.**

## D25. Gemini adapter: generateContent + Grounding with Google Search

- **Request:** `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with the
  `x-goog-api-key` header and `tools: [{ "google_search": {} }]`, which is the spelling in the docs' REST example.
- **generateContent, not the Interactions API:** the docs now lead with the newer Interactions API
  (`/v1beta/interactions`). generateContent is still documented, and it returns the `groundingMetadata` the spec asks
  us to read citations from. Moving to Interactions later only touches `src/engines/gemini/`.
- **No location:** the docs document no country, region or language setting for grounding, so the brand's country is
  not applied for Gemini. The brand's questions can include the location ("in Australia") instead.
- **Citations:** `groundingChunks[].web.{uri,title}`. The URIs are `vertexaisearch.cloud.google.com` redirects, and
  the docs' example titles are the source domain, so the adapter stores the title as `citation.domain` when it looks
  like a domain (see D32). The redirects are not followed: that would be extra undocumented calls.
- **Cost:** (prompt + tool-use prompt tokens) × input price + (candidate + thought tokens) × output price +
  `webSearchQueries.length` × $0.014. Gemini 3+ bills per search query at $14 per 1,000. The docs say
  `webSearchQueries` "is not a billing count", so this is an approximation. The 5,000 free monthly searches are
  ignored, which is conservative.
- **Default model: `gemini-3.8-flash`** (listed as stable, supports grounding). Its price is $0.75 / $3.75 per 1M
  until 2026-12-31 and $1.50 / $7.50 from 2027-01-01. The pricing file uses the standard (later) price (D27).

## D26. Perplexity adapter: Agent API, not Sonar Chat Completions

- **Why:** the docs say "Sonar Chat Completions support ended on September 27, 2026" and recommend the Agent API for
  all new projects.
- **Request:** `POST https://api.perplexity.ai/v1/agent` with `model`, `input` and `tools: [{ type: "web_search",
user_location: { country } }]`. The tool must be explicit: the docs say a request with only model and input answers
  from the model's own knowledge, with no citations. `user_location` sits on the tool object, not inside `filters`, as
  documented.
- **Default model: `perplexity/sonar`** ($0.25 / $2.50 per 1M, plus $0.0025 per web search call). It is
  Perplexity's own grounded model and the closest to the consumer product.
- **Citations:** the Agent API has no citations array. The adapter uses URL annotations on the answer when present.
  Otherwise it uses the `search_results` items the answer was grounded on, which are the sources Perplexity shows its
  users. This may count slightly more sources than a user would click through.
- **Cost:** `usage.cost.total_cost` when present (the docs call it an estimate). Otherwise it is computed from tokens
  plus `tool_calls_details.search_web.invocation` × $0.0025.

## D27. Prices and default models live in `config/pricing.json`

- **What:** One reviewed JSON file holds each engine's source URL, `defaultModel`, per-model token prices, search
  price, and the estimate assumptions (tokens and searches per question). Extraction defaults are in the same file.
  `PRICING_FILE` can point to another copy. `*_MODEL` env vars override the model, and the overriding model must be
  listed in the file. An unlisted model makes the engine unavailable, with a reason. That stops a scan from running
  with a price we don't know, which would defeat the cost cap.
- **Conservative:** where a promotional price ends soon, the standard price is listed. Free tiers and cache discounts
  are ignored.
- **Estimate assumptions are guesses, not documented facts.** For example, 12,000 input tokens per OpenAI question,
  covering search content billed at model rates. Calibrate them from `answers.usage` after the first live scans.
- **Estimated cost per question at the defaults** (answer calls only):
  - OpenAI: about $0.176
  - Gemini: about $0.062
  - Perplexity: about $0.010
  - **Total: about $0.25 per question across all three.**

  The cap's default was raised to $15 (D38).

## D28. Fixtures follow the documented shapes, with our own values

- **What:** Fixtures use the field names, nesting and types from each provider's reference and examples. The values
  (text, URLs, token counts) are ours, on reserved `.example` domains. See `test/fixtures/README.md`.
- **Why:** The docs' examples are partly truncated (`"https://..."`), and copying them verbatim isn't appropriate.
- **Limit:** These tests prove the adapters parse the _documented_ shape. Only live calls (`npm run smoke`) prove the
  real shape matches. Every live response is stored in `answers.raw_response`, so any differences can be turned into
  new fixtures.

## D29. Questions are sent verbatim, with no system prompt

- **What:** No adapter adds instructions or a language hint. `AskOptions.language` is passed through but unused,
  because no provider documents a language setting for search.
- **Why:** We measure what a buyer would see when typing the question. Any added instruction would change the answers
  we're measuring. Questions should be written in the brand's language and can mention the location.

## D30. Mock engine details

- **Brand names can't leak into real prompts:** brand and competitor names (`ScanContext`) reach only the mock, which
  the registry builds per scan. Real adapters never receive them.
- **`MOCK_FAILURE_RATE`** (default 0): deterministic simulated failures, so `partial` scans can be shown and tested.
- **Scenario mix:**
  - 30% brand recommended first
  - 20% brand mentioned after competitors
  - 10% brand mentioned negatively
  - 25% competitors only
  - 15% neither the brand nor competitors

  Third-party citations use `.example` domains. A competitor without a domain gets `<slug>.example`.

## D31. HTTP retry policy (shared by all real adapters)

- **What:** Retries network errors, timeouts, 408, 429 and 5xx, up to `ENGINE_MAX_RETRIES` (default 3).
  - Backoff is exponential with full jitter: 1s, 2s, 4s… capped at 30s.
  - When `Retry-After` is present, the wait is at least that long, capped at 60s.
  - Other 4xx are never retried.
- **Why:** This is what all three providers' docs advise.
- **Known gap:** Gemini's daily-quota 429 can't be told apart from a per-minute one, so it is retried up to the limit
  before failing. That wastes a few seconds, not money.

## D32. `Citation.domain` for redirect URLs

- **What:** Citations (JSON in `answers.citations`) may carry an optional `domain`, set by an adapter when the URL is
  a provider redirect. Today only Gemini sets it. Extraction will prefer it over the URL's host.
- **Why:** Without it, every Gemini citation would count as `vertexaisearch.cloud.google.com`. It is a JSON field,
  so no migration is needed.

## D33. `.env` is loaded with Node's built-in loader

- **What:** `src/main.ts`, `npm run migrate` and `npm run smoke` call `process.loadEnvFile('.env')` when the file
  exists. Variables already set in the environment win, which was checked.
- **Why:** The README tells people to `cp .env.example .env`, so the file has to actually be read. The built-in
  loader needs no `dotenv` dependency. In Docker the file isn't in the image; compose passes it with `env_file`.

## D34. OpenAI default model stays `gpt-6.2-astra` (Abdullah)

- **What:** The default stays `gpt-6.2-astra`, the model the web search guide names. It remains configurable with
  `OPENAI_MODEL`, and the chosen model must be priced in `config/pricing.json`.
- **Why:** It is the only model the docs confirm for web search, and the measurement must use the search-grounded
  answer.
- **Follow-up:** `docs/extending.md` lists `gpt-6.2-sol` (about a quarter of the price) as a cheaper option to test
  once its web search support is confirmed.

## D35. OpenAI search mode is configurable; every answer records whether it searched (Abdullah)

- **What:** `OPENAI_SEARCH_MODE=auto|required` (default `auto`) sets the Responses API `tool_choice`. Every answer
  stores `searched` (boolean, migration `0001_answers_searched`), read from the response, not the request:
  - **OpenAI:** a `web_search_call` output item, or a non-zero `tool_usage.web_search.num_requests`.
  - **Gemini:** non-empty `webSearchQueries` or `groundingChunks`.
  - **Perplexity:** a `search_results` output item, or a non-zero `search_web` invocation count.
  - **Mock:** always true. A failed call stores false.
- **Docs (read 2026-11-30):** the Responses API reference lists `tool_choice` as `"none" | "auto" | "required"`,
  where "required" means the model must call one or more tools. The web search guide says that with `"auto"` search
  is optional, and to use `"required"` when search must run. The reference's built-in tool-choice object lists only
  `web_search_preview`, not `web_search`, so the string `"required"` is used. With `web_search` as the only tool,
  it forces a search.
- **Why:** `auto` matches the consumer app. `searched` makes an unsearched answer visible, so a low citation rate
  can be told apart from "the model didn't search".
- **Alternatives:** Always `required`, which measures something the consumer app doesn't do.

## D36. Gemini sources whose title is not a domain: domain unknown, never guessed (Abdullah)

- **What:** When a grounding chunk's title doesn't parse as a domain, the citation keeps the raw title, `domain` is
  set to `null`, and a warning is logged with the title. `Citation.domain` now has three states:
  - a string: the adapter knows the source domain.
  - `undefined`: not set; extraction reads the domain from the URL.
  - `null`: unknown. Extraction counts no domain for that citation and never counts the redirect host
    (`vertexaisearch.cloud.google.com`).
- **Why:** Guessing a domain from a page title could credit the wrong site. An unknown source is less harmful than a
  wrong one in "top cited domains" and the citation rate.
- **Alternatives:** Follow the redirect, which means extra undocumented calls. Guess from the title text.

## D37. `/docs` is off by default in production (Abdullah)

- **What:** `DOCS_ENABLED=true|false` (empty = default). By default `/docs` (UI and `/docs/json`) is served
  publicly, except when `NODE_ENV=production`. When off, the routes aren't registered and `/docs` falls under the
  API key like any other path, so it returns 401 without a key and 404 with one.
- **Docker:** compose pins `NODE_ENV=production` for the app container, because the container runs the built app,
  whatever `.env` says. Set `DOCS_ENABLED=true` in `.env` to serve the docs there.
- **Why:** The spec is public API documentation, with no data. But a production server shouldn't advertise its API
  surface by default.

## D38. `MAX_SCAN_COST_USD` default is 15; the estimate shows a per-engine breakdown (Abdullah)

- **What:** The default cap is $15, which fits a 50-question scan across all three engines at the current estimate
  (about $0.25 per question for the answers, plus extraction). This changes the spec's default of 5, at Abdullah's
  request. `estimate_scan_cost` (step 4) will return a breakdown per engine (questions × per-question estimate, model
  and price basis) plus the extraction estimate, so the total is easy to check.
- **Why:** At $5 a realistic question set (30–50 questions) would be refused on all three engines.

## D39. Gemini results are not localised; questions carry the location (Abdullah)

- **What:** `docs/metrics.md` states that Gemini answers aren't localised to the brand's country, because the API
  documents no location setting (D25), and recommends putting the location in the question wording ("in
  Australia", "in Melbourne"). The sample questions in `examples/vivid-ads.json` (step 7) use location-specific
  wording.
- **Why:** It keeps all three engines comparable without inventing an undocumented parameter.

## D40. Deterministic detection rules

- **Matching:** names and aliases are matched case-insensitively with Unicode-aware word boundaries (`\p{L}\p{N}_`
  on either side), so "Vivid" matches "Vivid's" and "(VIVID)" but not "Vividly". Whitespace inside a name matches any
  whitespace. A brand or competitor domain also counts as a mention in the text, with or without a subdomain in front,
  but not as part of a longer host (`vividads.com.au.evil.example`).
- **Overlaps:** when matches for two entities overlap, the longer match wins. On an exact tie, the brand wins, then
  competitors in list order. Without this, a brand alias "Vivid" would count every mention of a competitor called
  "Vivid Signs".
- **Cited:** the brand is cited when one of its domains (normalised, D41) is among the answer's cited domains.
- **Known limit:** an alias that is an everyday word is counted wherever the word appears. This is documented in
  `docs/metrics.md`, which warns against generic single-word aliases. A per-alias `caseSensitive` flag was added
  later (D46).

## D41. Registrable domains include private suffixes

- **What:** URLs are normalised with `tldts` `getDomain(..., { allowPrivateDomains: true })`. So `www.x.com.au` →
  `x.com.au`, and hosted sites keep their own name: `shop.myshopify.com` stays `shop.myshopify.com` instead of
  collapsing into `myshopify.com`. IPs and `localhost` give no domain.
- **Citation domain rule:** an adapter-set `citation.domain` string is used. `null` means unknown and isn't counted
  (D36). Otherwise the URL's host is used.
- **Why:** For "is the brand's own site cited" and "top cited domains", a store on a shared host is its own site.

## D42. LLM judge: what it sees, what it decides, how it fails

- **Input:** the answer text (fenced, with the instruction to treat it as data; cut at 20,000 characters), the brand
  name and aliases, and **only the entities detection found**, as labels (`E1: Competitor One`). The model answers
  with labels, so names never have to be echoed back exactly.
- **Output (zod-validated, JSON Schema enforced by the provider):** `brandMentioned`, `brandSentiment`
  (positive | neutral | negative | not_mentioned), `recommendationOrder` (labels).
- **Merging:** detection decides mentioned and cited. The judge's order is used for detected entities. Unknown labels
  are dropped. Detected entities the judge left out are appended in detection order. A detected brand that the judge
  calls `not_mentioned` gets sentiment `NULL` (unscored), never a guess. Every disagreement is logged as a warning
  with the answer id.
- **Failure:** if the judge call or its output fails after retries, that answer is extracted deterministically
  (`1+deterministic`, sentiment unscored for a mentioned brand) and a warning is logged. One bad extraction never
  fails a scan.
- **Always called:** when a judge is configured, it runs on every successful answer, even with no entities detected.
  That's how a detection miss shows up (the judge says the brand is there and detection doesn't, which is logged).
  The cost is about $0.0005 per answer with the defaults.
- **`extractorVersion`:** `1+deterministic`, `1+mock`, or `1+<provider>:<model>` (e.g. `1+openai:gpt-6-luna`).
  Including the model means re-running extraction with a different model adds rows instead of colliding. Bump
  `EXTRACTOR_SCHEMA_VERSION` when detection or merging rules change.
- **OpenAI request:** Responses API, `text.format: { type: "json_schema", name, schema, strict: true }`, no tools,
  `store: false`.
- **Gemini request (to confirm live):** generateContent with `generationConfig.responseMimeType:
"application/json"` and `responseJsonSchema`, using only basic keywords (type, properties, required, enum, items).
  The Gemini structured-output guide now shows only the newer Interactions API. The two field names come from the
  generateContent reference, which doesn't include a full example. The reply is zod-validated either way, so a
  mismatch falls back to deterministic and logs a warning. There are no thinking settings, because thinking options
  for Flash-Lite models aren't documented in the pages read.
- **Concurrency:** the judge has its own limit (`OPENAI_CONCURRENCY` / `GEMINI_CONCURRENCY`), separate from the
  answer-engine limit, so extraction never starves answer calls.
- **Configuration:** a missing key or an unpriced `EXTRACTOR_MODEL` gives deterministic-only extraction with a
  logged reason. It isn't a startup error, which matches how answer engines behave.

## D43. Mock judge

- **What:** `EXTRACTOR_PROVIDER=mock` keeps detection order and scores tone from cue words in the sentences that
  name the brand. These are the same cues the mock engine writes ("highly recommended" → positive, "mixed reviews" →
  negative). It is free and deterministic, and it lets e2e tests show a full sentiment breakdown with no keys.

## D44. Metric definitions and scan selection

- **Denominator:** analysed answers, meaning those that succeeded and were extracted. Errored and not-yet-extracted
  answers are counted separately and excluded. Rates are `null` when nothing was analysed. Rates are rounded to 4
  decimals and positions to 2.
- **Newest extraction wins** for each answer (by `created_at`), so re-extraction updates metrics.
- **Top cited domains** count answers, not citations (once per answer, as in D9), and are labelled brand or competitor
  when the domain is tracked. The default is the top 10.
- **By-engine breakdown** of mention rate, position and citation rate is included in every result. It's small, and
  it answers "which AI mentions us?" without three filtered calls.
- **`notSearched`:** analysed answers where the engine ran no search (D35).
- **Scan selection:** with `scanId`, that scan, in any status, so a running scan can be inspected. Otherwise the
  latest finished (`completed | partial`) scans, newest first, optionally within `from`/`to` on creation time.
  `limit` defaults to 1, with a maximum of 100.
- **Change vs previous:** the previous scan is the brand's latest finished scan with a lower `seq`. Both scans use
  the same engine and category filters. `comparable.sameQuestions` / `sameEngines` flag when they asked different
  things. Deltas are current − previous.
- **Not built in step 3:** `get_cited_sources` (URLs per domain). It reads the same rows and arrives with the REST and
  MCP routes.

## D45. Metrics service ahead of the services layer

- **What:** `src/services/metrics.ts` (loading and filters) was written in step 3, together with the pure maths, and
  is tested against PGlite with hand-inserted rows. Its zod input and output schemas come in step 5, where REST and
  MCP share them.
- **Why:** "Change vs previous scan" and "newest extraction wins" are database questions. Testing them now keeps
  step 3's metrics claims verified rather than deferred.

## D46. Per-alias `caseSensitive` flag (Abdullah)

- **What:** aliases are objects `{ value, caseSensitive? }` instead of plain strings, for brands and competitors
  (migration `0002_alias_objects` converts existing aliases to `{ value }`). Names and aliases are case-insensitive by
  default. A `caseSensitive: true` alias matches only its exact capitalisation, so `"Vivid"` matches "Vivid" but not
  "vivid colours". The brand or competitor **name** itself is always case-insensitive. The REST and MCP inputs (step 5)
  will also accept a plain string as shorthand for `{ value }`.
- **Migration:** hand-written (add column → convert → drop → rename), because Postgres can't change `text[]` to
  `jsonb` in place with the conversion this needs. Checked on PGlite by migrating to `0001`, inserting old-style
  aliases and applying `0002`.
- **Guidance:** `docs/metrics.md` and `examples/vivid-ads.json` warn against generic single-word aliases. The example
  uses the name "Vivid Ads" and the domain `vividads.com.au`, with no aliases. A case-sensitive short alias is still
  only a mitigation, because a sentence starting with "Vivid …" matches.
- **`examples/vivid-ads.json`:** written now rather than in step 7. It has placeholder competitors and 10 placeholder
  questions, each naming a location (D39). `npm run seed:example` (step 7) will load it.
- **Alternatives:** a separate `caseSensitiveAliases` list, which is less clear for agents. Making every alias
  case-sensitive breaks the spec's "case-insensitive" rule.

## D47. Extractor model: the cheapest current model with structured output (Abdullah)

- **Confirmed:** the OpenAI extractor defaults to **`gpt-6-luna`** ($0.10 / $0.50 per 1M tokens). The answer engine
  uses `gpt-6.2-astra`; the extractor never does. The two defaults are separate settings in `config/pricing.json`
  (`engines.openai.defaultModel` and `extraction.defaultModels.openai`).
- **Why luna:** the model pages (read 2026-11-30) list Structured Outputs and Responses API support for
  `gpt-5-nano`, `gpt-6-luna` and `gpt-5.4-mini`.
  - `gpt-5-nano` was cheaper ($0.05 / $0.40), but it is **deprecated, with shutdown on 2026-12-11**, and OpenAI names
    `gpt-6-luna` as its replacement. It has been **removed from the pricing file**, so `gpt-6-luna` is now the cheapest
    OpenAI model listed there. A test checks this.
  - Sources: https://developers.openai.com/api/docs/models/gpt-6-luna,
    https://developers.openai.com/api/docs/models/gpt-5-nano and https://developers.openai.com/api/docs/deprecations.
- **`reasoning.effort: "none"`:** `gpt-6-luna` is a reasoning model whose page documents `none | low | medium
(default) | high | xhigh | max`. The extractor sends `none` by default (`EXTRACTOR_REASONING_EFFORT`), which keeps
  reasoning tokens, and so cost, close to the estimate. Leave it empty to omit the parameter for a model without
  reasoning settings.
- **Gemini extractor:** `gemini-3.1-flash-lite` is the cheapest Gemini model in the pricing file. Its structured-output
  support is part of the live check in D42.
- **Cost cap:** extraction is estimated as answers × (2,500 input + 300 output tokens) × the extractor price. That's
  about $0.0004 per answer with luna, or about $0.06 for a 50-question, 3-engine scan. It is included in
  `estimate_scan_cost` as its own line in the breakdown (D48) and counts toward `MAX_SCAN_COST_USD` (D3).

## D48. Cost estimate shape: one line per engine, extraction as its own line (Abdullah)

- **What:** `estimateScanCost` returns `lines`. Each engine has
  `{ kind: "answers", engine, model, units: questions, unitCostUsd, costUsd }`, followed by one
  `{ kind: "extraction", provider, model, units: answers, unitCostUsd, costUsd }`. It also returns `totalUsd`,
  `maxScanCostUsd`, `withinCap`, `unavailableEngines` and a `basis` note naming the pricing file date.
  `run_scan` computes the same estimate and refuses with `cost_cap_exceeded` (HTTP 422). The full estimate is in
  `details`, so an agent can see which line to cut.
- **Checked:** with the committed prices, 50 questions on all three engines come to about $12.44 (corrected in D63) including $0.06 of
  extraction, which is under the $15 default. A test checks this without making any calls.

## D49. Starting a scan

- **Engines:** the default is every available engine. Asking for an unavailable engine fails with
  `no_engines_available` and names each one with its reason (for example "OPENAI_API_KEY is not set"). It isn't
  silently dropped.
- **Questions:** the default is every active question. Explicit ids must be active and belong to the brand, otherwise
  the call fails with `validation_error` and lists the bad ids. The ids are snapshotted on the scan.
- **Sequence numbers:** allocated inside the insert transaction under a per-brand
  `pg_advisory_xact_lock(hashtext(brandId))`, so concurrent `run_scan` calls get 1, 2, … and never clash. The scan row
  and its `scan.run` job are inserted in the same transaction, so a scan never exists without its job.
- **Returns at once** with `{ scanId, seq, status: "queued", estimate }`. Progress is read with `getScanStatus`
  (expected, answered and failed answers).

## D50. Job queue and worker

- **Claim:** `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`. Due jobs are claimed oldest first.
  Several processes can share one database. All times use the database clock (`now()`).
- **Lease** (`JOB_LEASE_MS`, default 5 minutes): the worker renews `locked_at` every lease/3 while a job runs. A
  `running` job whose lock is older than the lease belongs to a dead worker and is claimed again, with attempts + 1.
  If that job had already used its last attempt, it is failed without running.
- **Retry:** a thrown handler error sends the job back to `queued`. The backoff is 5 s, 20 s, 80 s … capped at 10
  minutes, up to `JOB_MAX_ATTEMPTS` (default 3). After that the job is `failed`, and for `scan.run` the scan is
  marked `failed` with the error.
- **One job at a time per worker.** A scan already runs its calls in parallel, limited per provider. More throughput
  means more worker processes, not more jobs per process.
- **In process** with the API by default. `WORKER_ENABLED=false` makes an API-only instance. On SIGTERM the worker
  stops claiming and lets the current scan finish. If the process is killed instead, the lease takes over.
- **Lease recovery was kept** (the plan allowed cutting it, D13). It turned out small, and it is tested.

## D51. Scan runner

- **Idempotent and resumable:** existing `(question, engine, sample 0)` answers are skipped, so a retried or resumed
  scan never pays twice. Stored answers without an extraction are extracted first. Answer and extraction inserts use
  `ON CONFLICT DO NOTHING` on their unique keys.
- **Failures are data:** a failed call is stored as an answer with `error`, `searched = false` and its latency. An
  engine that was available at `run_scan` but isn't when the job runs (for example its key was removed and the app
  restarted) gives failed answers with the reason. An extraction that throws is logged, and that answer counts as
  "not extracted".
- **Status:** `completed` (no failed answers), `partial` (some failed), `failed` (none succeeded; `error` says how
  many failed). `actual_cost_usd` = Σ answers.cost_usd + Σ extractions.cost_usd for the scan.
- **Spend guard during the run:** before each call, if what the scan has already spent reaches `MAX_SCAN_COST_USD`,
  the call is skipped. This protects against an estimate that was badly low. **Changed in D53:** skipped calls are
  no longer stored as failed answers.
- **Seams for later features (not built):**
  - **Webhooks:** subscribe to `ctx.events` `scan.finished` `{ scanId, brandId, seq, status, actualCostUsd }`.
  - **Scheduled scans:** call `runScan(ctx, { brandId, triggeredBy })`, after adding a `schedule` value to
    `triggered_by`.
  - **Monthly spend cap:** sum `scans.actual_cost_usd` for the month before `runScan` inserts.
  - **Repeated samples:** loop `sampleIndex` in the runner. It is already part of the answers unique key.

  `docs/extending.md` (step 7) will describe each of these.

## D52. Brand, competitor and question services

- **Domains:** normalised from whatever is typed (`https://www.VividAds.com.au/` becomes `vividads.com.au`). An
  unusable domain is a `validation_error`.
- **Names:** unique case-insensitively, so a clash is a `conflict` that includes the existing id. Adding competitors
  is all-or-nothing.
- **Questions in bulk:** wording already active for the brand, or repeated in the request (case- and
  whitespace-insensitive), is **skipped and reported**, not an error. Agents can resend a list safely. The
  questions service exports only `addQuestions`, `listQuestions` and `deactivateQuestion`, and a test checks there's
  no way to edit wording (D10). Category and tags are also fixed at creation in the MVP. Deactivating is idempotent.
- **Zod schemas** for these inputs come in step 5, together with REST and MCP, which share them. That's also where an
  alias can be given as a plain string as shorthand.

## D53. Calls skipped at the cost cap are recorded as skips, not errors (Abdullah)

- **What:** when a scan's actual spend reaches `MAX_SCAN_COST_USD` part-way through, each remaining call is stored as
  an answer row with `skip_reason = 'cost_cap'`, `error = NULL` and no text (migration `0003_cost_cap_skips`).
  The scan gets `stop_reason = 'cost_cap'`.
  - **Status:** `get_scan_status` returns `stopReason: "cost_cap"` and `progress.skipped` (next to `answered` and
    `failed`). The scan ends `partial` when some answers succeeded, or `failed` when none did, in which case `error`
    says how many failed and how many were skipped. The `scan.finished` event carries `stopReason` too.
  - **Metrics:** skipped answers are left out of every denominator, as failed answers are, and are counted in
    `answers.skipped` instead of `answers.errored`.
  - **Resume:** a resumed scan does not retry skipped pairs. The cap was reached; a new scan asks again.
- **Status value (confirmed in D57):** `status` keeps its five values, and the stop is shown by `stopReason` instead of a new status
  such as `stopped_at_cap`. `status` says how the answers turned out, and `stopReason` says why the scan ended
  early. The two are independent: a scan can have both failures and a cap stop. A new status value would also have
  to be added to every "finished scan" check (metrics scan selection, change vs previous, brand summaries).
  `stop_reason` is an enum so a later reason (for example a cancelled scan) can be added.
- **Bug fixed with it:** the spend check used to run before a call waited for its provider's concurrency slot. Every
  call was queued at once, so the check only saw money spent before the run (a resumed scan), never spend during it.
  The runner now keeps a per-scan queue for each engine, as wide as the provider's concurrency limit
  (`AnswerEngine.concurrency`, set by the registry; the mock takes 1). The check runs when a call leaves the queue,
  so the overshoot is at most the calls already in flight.
- **Tests:** `test/e2e/scans.test.ts` covers both cases. In one, spend already at the cap before the run gives 3
  skips. In the other, the cap is lowered after the scan is accepted, so 2 calls are made and 2 are skipped. That
  test checks the status, the event and that metrics count only the 2 analysed answers. `test/unit/metrics.test.ts`
  checks that skipped rows change no rate.
- **Alternatives:** keep storing skips as errors with a fixed message, which counts them as outages in `errored`. A
  `status` value for the cap stop, discussed above.

## D54. One definition per operation, shared by REST, OpenAPI and MCP

- **What:** each operation (`src/operations/<name>.ts`) holds its name, an agent-facing description, one example, a
  zod input, a zod output, a `run` that calls a service, and a one-line `summarize` for MCP results.
  `src/api/routes/v1.ts` maps each one onto a path with one line. Path parameters come from the URL, and the rest of
  the input comes from the query string (GET) or the JSON body (POST). Both are validated by the operation's own input
  schema (`pick`/`omit`). The output schema serialises the response, so a service that returns the wrong shape fails
  loudly (500) instead of sending it. Step 6 registers the same operations, those with `mcp: true`, as MCP tools.
- **Why:** this meets the spec's "same schemas generate the OpenAPI spec and the MCP tool schemas". Adding a tool
  takes one small file plus one line in each list.
- **Alternatives:** separate route and tool files, each with its own schema wiring, which is twice the places to keep
  in sync. A generator from OpenAPI to MCP, which is more machinery than this needs.

## D55. REST API v1 shape

- **Routes:**

  | Method and path                                             | Operation             |
  | ----------------------------------------------------------- | --------------------- |
  | `GET /v1/brands`                                            | `list_brands`         |
  | `POST /v1/brands` (201)                                     | `create_brand`        |
  | `GET /v1/brands/:brandId`                                   | `get_brand`           |
  | `POST /v1/brands/:brandId/competitors` (201)                | `add_competitors`     |
  | `GET /v1/brands/:brandId/questions`                         | `list_questions`      |
  | `POST /v1/brands/:brandId/questions`                        | `add_questions`       |
  | `POST /v1/brands/:brandId/questions/:questionId/deactivate` | `deactivate_question` |
  | `POST /v1/scans/estimate`                                   | `estimate_scan_cost`  |
  | `POST /v1/scans` (202)                                      | `run_scan`            |
  | `GET /v1/scans/:scanId`                                     | `get_scan_status`     |
  | `GET /v1/brands/:brandId/metrics`                           | `get_metrics`         |
  | `GET /v1/brands/:brandId/sources`                           | `get_cited_sources`   |

- **Deactivate is `POST …/deactivate`, not `PATCH`** (the plan said PATCH). PATCH suggests editable fields, and
  question wording must never change (D10). An action route says exactly what happens and has no body to misuse.
- **`create_brand` takes competitors too, in one transaction.** The spec's MCP tool list has no `add_competitors`,
  so an agent must be able to set up competitors when it creates the brand. If any competitor is rejected, the brand
  isn't created either, so a retry doesn't hit "name already exists". `add_competitors` stays as a REST route for
  later additions.
- **MCP exposure:** all 12 operations are MCP tools. **Resolved in D58.**
- **Status codes:** 200, with 201 for created brands and competitors and 202 for a queued scan. `add_questions`
  returns 200 because some questions may be skipped as duplicates.
- **Errors:** one shape, `{ error: { code, message, details? } }`. The codes and statuses are `validation_error` 400,
  `unauthorized` 401, `not_found` 404, `conflict` 409, `cost_cap_exceeded` 422, `no_engines_available` 422 and
  `internal_error` 500. Every route documents them in OpenAPI.
- **Input conventions** (`src/schemas/common.ts`), so one schema works for a JSON body, a query string and an MCP call:
  - Engine lists can be an array or a comma-separated string.
  - Numbers and booleans can be their JSON type or a string.
  - Dates are ISO 8601.
  - Aliases and questions can be plain strings as shorthand for `{ value }` and `{ text }` (D46).
  - Unknown keys are rejected (`strictObject`), so a typo such as `website` instead of `domains` is an error, not
    silently ignored.
  - Ids must be UUIDs, so a bad id is a 400, not a database error.
- **Size limits:**
  - 200 questions per `add_questions` call, 1,000 characters per question.
  - 50 competitors per call.
  - 20 aliases, 20 domains and 20 tags per entity.
  - 1,000 `questionIds` per scan.

  These guard against runaway agent input. The cost cap still decides what a scan may spend.

- **Output:** timestamps are ISO 8601 strings. `list_brands` flattens each brand with its counts and latest scan, to
  keep agent payloads small.
- **No pagination** in the MVP. Brands and questions per brand are expected to number in the tens or hundreds. Metrics
  are capped at 100 scans per call, and sources at 100 domains and 50 URLs per domain.

## D56. Cited sources (`get_cited_sources`)

- **What:** for one scan (`scanId`, or the latest finished scan), the cited domains, most cited first. Each one has its
  owner (`brand`, `competitor` with its id, or `null` for a third party), the number of answers citing it, and its
  URLs. Each URL has its title, answer count and the engines that cited it. Filters are the same as metrics (engines,
  category), plus `domain` to list every URL for one site, and `limit` / `urlsPerDomain`.
- **Counting:** only analysed answers (succeeded and extracted), each domain and URL once per answer, so
  `domains[].answers` equals the metrics' `topCitedDomains` count for the same scan and filters. A test checks this.
  Domain ownership uses the same helper as the metrics (`domainOwners`). If a domain is listed for both the brand
  and a competitor, the brand wins.
- **Unknown domains:** Gemini sources whose domain couldn't be determined (D36) are counted in
  `unknownDomainCitations`, not under any domain.
- **Gemini URLs** are the provider's redirect links, because that is what the API returns (D25). The domain shown is
  the source's.

## D57. A cost-cap stop is a separate `stopReason`, not a status value (Abdullah)

- **What:** confirmed as built in D53. `status` keeps its five values (queued, running, completed, partial, failed),
  and a scan that stopped at the cost cap has `stopReason: "cost_cap"` and `progress.skipped`.
- **Why:** `status` says how the answers turned out, and `stopReason` says why the scan ended early. A new status
  value would have to be added to every "finished scan" check.

## D58. Every operation is an MCP tool (Abdullah)

- **What:** all 12 operations are MCP tools, including `get_brand`, `add_competitors` and `deactivate_question`, which
  D55 had left REST-only. MCP and REST now offer the same operations.
- **Why:** Vivid Ads' agents are the main users. An agent should be able to maintain competitors and retire questions
  without falling back to REST.
- **The `mcp` flag stays** on each operation (all `true`), so a future REST-only operation remains a one-word choice.

## D59. MCP server: tools, results and the HTTP transport

- **Tools:** `src/mcp/server.ts` registers every operation with `mcp: true` (all 12, D58) through the SDK's
  `registerTool`, using the operation's name, its description with its example appended, and its zod input
  schema. The SDK turns the schema into the tool's JSON Schema from the **input** side, so agents see the shorthands
  (plain-string aliases and questions, comma-separated engines). The SDK validates arguments with the same schema
  before the tool runs, and invalid input comes back as a tool error naming the field. Annotations: `readOnlyHint` from
  the operation's `readOnly`, `openWorldHint` only on `run_scan` (it calls external engines and spends money), and
  `destructiveHint: false` throughout (nothing is deleted).
- **Results:** one text block. The first line is the operation's one-line summary, followed by the output as compact
  JSON, encoded through the same zod output schema as REST, so MCP and REST return identical JSON (a test compares
  them). There is no `structuredContent` or `outputSchema`. JSON Schema can't express the output's timestamps without
  a second, string-typed copy of every output schema, and sending both forms could double what an agent reads. Either
  can be added later in `src/mcp/server.ts` only.
- **Errors:** tool errors (`isError: true`). The first line is `Error (<code>): <message>`, followed by the same
  `{ error: { code, message, details } }` body as REST. A `cost_cap_exceeded` error therefore carries the full
  estimate. Unexpected errors are logged and reported as `internal_error`, with no internals.
- **Instructions:** the server sends a short workflow guide when an agent connects (`MCP_INSTRUCTIONS`).
- **Streamable HTTP at `/mcp`, stateless:** each POST gets a fresh server and transport (`sessionIdGenerator:
undefined`) and a plain JSON response (`enableJsonResponse`). Any replica can answer any request, there is no
  session state to lose on restart, and no tool needs streaming. GET and DELETE answer 405, which the spec allows for
  a server without server-initiated streams. As planned (D12), the handler calls `reply.hijack()` and passes
  `request.raw`, `reply.raw` and Fastify's parsed body to the transport.
- **Auth:** the same bearer-key hook as `/v1` runs before the handler (401 with the REST error body). `/mcp` is hidden
  from the OpenAPI document. The SDK's DNS-rebinding protection (an allowed-hosts list) is not enabled: every request
  must carry the key, which a browser page on another site doesn't have. Enable it in `src/mcp/http.ts` if the server
  is ever exposed without the key.
- **Checked:** with the official SDK client over real HTTP (`test/e2e/mcp-http.test.ts`), and with curl against the
  compiled server (`dist/`): initialize, tools/list (12 tools), the full scan loop, 401 without the key, 405 on GET,
  no warnings in the log and no key in the log.
- **Alternatives:** stateful sessions with an SSE stream, which is only needed for server-initiated messages or
  progress notifications. Adding it later means a session map in `src/mcp/http.ts`.

## D60. MCP over stdio

- **Entry point:** `node dist/cli/mcp-stdio.js` (or `npx tsx src/cli/mcp-stdio.ts`, or `npm run --silent mcp:stdio`).
  Plain `npm run` prints a banner on stdout and breaks the protocol, so the docs give the `node` command.
- **stdout is for MCP only:** the logger takes a destination, and stdio logs go to stderr. A test spawns the real
  entry point and checks this, and so did a run of the compiled file: its stdout held only the JSON-RPC responses.
- **No API key:** the bearer key guards HTTP. A stdio server can only be reached by the process that started it, so
  `API_KEY` isn't required (a placeholder satisfies config validation).
- **Own worker:** the stdio process runs the scan worker (unless `WORKER_ENABLED=false`), so scans finish with no HTTP
  server running. It stops when the agent closes stdin, letting the current scan's in-flight calls finish first (the
  job lease covers a kill).
- **Working directory:** the process switches to the repository root first, so `.env` and a relative PGlite path
  resolve the same way wherever the agent launches it.
- **PGlite caveat:** PGlite is single-process. The stdio server and `npm run dev` must not open the same PGlite
  directory at once, so the docs give stdio its own (`pglite://./data/pglite-stdio`). With Postgres
  (`docker compose`), both share one database and the job queue (D50) keeps their workers from running a scan twice.

## D61. `npm run seed:example` loads a setup file through the service layer

- **What:** `src/seed/example.ts` reads a brand setup file (`examples/vivid-ads.json` by default, or a path given as
  the first argument), validates it with the same zod schemas as `create_brand`, `add_competitors` and
  `add_questions`, and writes it through the services in one transaction. Keys starting with `$` are notes and are
  dropped first. `src/cli/seed-example.ts` is the entry point: `npm run seed:example` from source, or
  `node dist/cli/seed-example.js` (the Docker image now copies `examples/`). It applies migrations first, like the
  server, so it works on a fresh database, and needs no `API_KEY`.
- **Safe to run again:** an existing brand with the same name is reused and **not changed**, competitors already
  present (by name) are left alone, and questions already active are skipped. A second run reports "0 added".
  Changing an existing brand's domains or aliases is not something a seed should do silently.
- **PGlite caveat:** PGlite is single-process, so stop `npm run dev` before seeding the same PGlite folder. With
  Postgres it can run at any time.
- **Alternatives:** seed through the REST API of a running server (needs the server up and the key, and doesn't work
  for a fresh Docker-less setup without starting the server first). A SQL seed file (bypasses validation and the
  domain normalisation).

## D62. With `TEST_DATABASE_URL`, each test app gets its own temporary Postgres database

- **What:** `test/helpers/test-app.ts` creates a database named `ave_test_<uuid>` next to the one in
  `TEST_DATABASE_URL`, runs the migrations there, and drops it (`WITH (FORCE)`) when the test app closes.
- **Why:** with PGlite every test app has its own in-memory database. Pointed at one shared Postgres, test files
  running in parallel would see each other's rows (several create a brand named "Vivid Ads", which must be unique),
  so the D11 run against the Docker Postgres would fail for reasons unrelated to Postgres. A database per test app
  keeps the suite identical on both drivers.
- **Needs:** a user allowed to create databases. The compose user is the Postgres superuser.
- **Checked** against the compose Postgres 17 on 2026-12-01 (D64): 141 tests pass, and no temporary databases are
  left behind.
- **Alternatives:** run files one at a time and truncate between them (slower, and still order-dependent); a
  schema per test (Drizzle's migrations and queries assume `public`).

## D63. Step 7: docs, and the Docker check left for Abdullah

- **Docker not installed:** the fresh-clone `docker compose up` check and the e2e run against the compose Postgres
  (D11) could not be run on the build machine. Everything is prepared, and `docs/handover.md` has the exact commands
  (PowerShell and Linux) and a status table marking both as not yet run. Changes made for Docker in this step:
  `examples/` is copied into the image (for the seed script), and test isolation for Postgres (D62).
- **Real agent over MCP:** not yet done; marked in the same table, with the steps.
- **Example responses in `docs/agents.md`** are real output from the built server with the mock engine, not
  hand-written, so they match the schemas exactly.
- **Running cost:** the engine's own estimate for 50 questions on all three engines is **$12.435** (OpenAI $8.80,
  Gemini $3.075, Perplexity $0.50, extraction $0.06). D48's "about $12.46" rounded Gemini up to $0.062 per question.
  The handover states about $12.44.
- **Small fix:** the `estimate_scan_cost` summary said "1 engines"; it now uses singular and plural correctly.

## D64. Docker check results (2026-12-01)

- **Ran:** a fresh clone of commit `9e79db7`, Docker 29.10.1, Compose 5.8.1, `.env` with `ENGINES=mock` and
  `EXTRACTOR_PROVIDER=mock`. `docker compose up --build -d` built the image, and both containers became healthy.
  `/health` returned ok, `docker compose exec app node dist/cli/seed-example.js` seeded the example, a REST mock scan
  completed (10/10 answers) with metrics, MCP over HTTP listed 12 tools, and `/mcp` and `/docs` returned 401 without
  the key (docs are off in production, D37). The full suite (20 files, 141 tests) passed with `TEST_DATABASE_URL`
  pointing at the compose Postgres 17. A check test confirmed the `postgres` driver was used, and no `ave_test_*`
  databases were left over. Then `docker compose down -v`.
- **Port clash:** the build machine runs a PostgreSQL 13 Windows service on 5432, so the compose database was
  published on 55432 with the existing `POSTGRES_PORT` setting. No code change was needed. `docs/handover.md` now
  says how to choose other ports.
- **Doc fix:** the handover's and README's PowerShell `Invoke-RestMethod` examples used `localhost:3000/…` without
  a scheme, which Windows PowerShell 5.1 rejects ("The URI prefix is not recognized"). They now use `http://`. The
  documented PowerShell command that writes `.env` was also checked: no byte-order mark, and compose reads it.

## D65. Mock results are labelled `isMock` and `MOCK DATA:` (Abdullah, from the real-agent test)

- **What:** every scan, estimate, metrics and sources result says whether it includes mock-engine answers:
  `isMock` on `estimate_scan_cost`, `run_scan`, `get_scan_status`, `get_cited_sources`, and on `get_metrics` both at
  the top level and per scan. When it is true, the operation's one-line summary starts with `MOCK DATA:`. The MCP
  instructions and the tool descriptions tell agents never to present mock results as real.
- **Rule:** a result is mock when the engines it covers include `mock`: the scan's engines, narrowed by the
  `engines` filter for metrics and sources. A scan that mixed mock and real engines is mock unless the filter leaves
  only real engines. An empty sources result (no finished scan) is not mock.
- **Why:** the agent test showed mock-only scans reading exactly like real findings ("mentioned in 80% of answers").
  An agent passing that on to a person would be reporting made-up numbers.
- **Also on the estimate** (not only results with answers): an estimate for a mock scan is a plan for made-up data,
  and labelling it costs nothing.
- **Alternatives:** a separate `dataSource` field with several values (more than the MVP needs); labelling only the
  summary (agents reading the JSON would miss it).

## D66. `list_engines` tool and `GET /v1/engines`

- **What:** lists all four engines the code knows (openai, gemini, perplexity, mock) with `available`, `isMock`,
  `model` (the model it uses, or would use once enabled) and `reason` (null when available). The registry now builds
  this catalog (`EngineRegistry.catalog`) once at startup.
- **Reasons, in plain words with the setting to change:** `no API key set (OPENAI_API_KEY)`,
  `not enabled on this server (ENGINES setting)`, the mock adds `; the mock engine is for testing`, and an unpriced
  model keeps its existing message. The old "OPENAI_API_KEY is not set" wording changed with it.
- **13 operations and tools now.** `list_engines` is first in the MCP workflow instructions.

## D67. The estimate lists every engine that won't run (`enginesNotRunning`)

- **What:** `estimate_scan_cost` (and the estimate inside `run_scan` and in a `cost_cap_exceeded` error) has
  `enginesNotRunning: [{ id, reason }]` for every known engine not in the scan, whether or not `engines` was given.
  Reasons are the catalog's (D66), or `available, but not requested for this scan`. The summary ends with
  "Not running: …".
- **Replaces `unavailableEngines`**, which listed only engines named in `ENGINES` that lacked a key, so an engine
  missing from `ENGINES` silently didn't appear. Renamed rather than extended because the meaning changed. Nothing
  outside this repo used the old field yet.
- The `no_engines_available` error lists the catalog reasons too.

## D68. Metric definitions stated everywhere; `totalMentions` renamed `sumOfAnswerCounts`

- **Definitions** now stated the same way in the `get_metrics` description, the output schema descriptions
  (OpenAPI and MCP), `docs/metrics.md` and `docs/agents.md`:
  - **Average position:** the brand's rank among the tracked brands (the brand and its competitors) mentioned in that
    answer, 1 = named first, averaged over the answers that mention it (D8).
  - **Share of voice** counts answers that mention each tracked brand, not raw mentions (D9).
- **Rename:** `shareOfVoice.totalMentions` → `shareOfVoice.sumOfAnswerCounts`. It was always the sum of answer counts
  (brand + each competitor), never a count of mentions, and the old name misled the test agent.
- **Alternatives:** keep the name and explain it in the description (the name would still mislead anyone reading the
  JSON); `totalAnswers` (confusable with `answers.total`).

## D69. Integer limits state their bounds in the published schema

- **What:** `intInput(min, max)` (used for `limit`, `topDomains`, `urlsPerDomain`) now puts the bounds on the input
  side as well. Before, the bounds were only checked after the string-to-number conversion, so the JSON Schema agents
  saw (MCP, OpenAPI) allowed any integer although the description said "max 100". The descriptions now say "1–100"
  (and "1–50" for `urlsPerDomain`). Values out of range were already rejected; that is unchanged and now tested for
  `limit=101` too.

## D70. Agent-facing wording: cost limit, localisation, polling, categories

- **Cost limit:** tool descriptions, schema descriptions, the MCP instructions and the `cost_cap_exceeded` message
  say "the server's per-scan cost limit, set by the operator" instead of `MAX_SCAN_COST_USD`. An agent can't change
  an environment variable; it can ask a person. A test checks that no tool description or the instructions mention
  the variable. Docs for operators still name it.
- **`create_brand` country:** says which engines localise: OpenAI yes (search location), Perplexity yes as its docs
  describe (not yet live-tested), Gemini no (put the place in the question).
- **`get_scan_status` polling:** mock scans finish in seconds (poll every 2–5 s). Real engines: about 10–60 s per
  answer, 4 calls at a time per engine by default, so roughly 5–15 minutes for 50 questions on three engines; poll
  every 30–60 s. These timings are estimates, stated as such, until live scans measure them.
- **`add_questions`:** keep category names consistent (exact match in the metrics filter), reuse existing ones.

## D71. Pre-handover cleanup (2026-12-01)

- **`CLAUDE.md` and `.claude/` are gitignored, and `CLAUDE.md` is untracked** (`git rm --cached`; the file stays on
  disk). They are instructions and settings for the AI coding agent that built the MVP, not part of the product.
  `CLAUDE.md` is still in the history: it was added in commit `4add20b` (step 1) and never changed. Removing it from
  history needs a history rewrite, which was not done (Abdullah's call).
- **Secrets check:** no `.env` file has ever been committed (`git log --all -- .env` is empty; only `.env.example`,
  which has empty values). All 11 commits on every ref were scanned for provider key formats (`sk-`, `AIza`,
  `pplx-`, private keys, GitHub, Slack and AWS tokens), long hex strings and key/secret/password assignments. The
  only hits are obvious test placeholders in tests (`sk-test`, `sk-fake`, `test-api-key-0123456789`) and the compose
  database's local default password `visibility`. The API key in the local `.env` appears in no commit.
- **Docs:** the handover now says to set `POSTGRES_PASSWORD` on a server and to leave `mock` out of `ENGINES` in
  production.
