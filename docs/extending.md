# Extending the engine

Read this first if you are a developer or an AI agent about to change the engine. It says which files to touch for
each common change, and how the "later" features (webhooks, scheduled scans, a monthly spend cap, scan comparison,
repeated samples) plug into seams that already exist.

Before you start, skim [architecture.md](architecture.md) (layers and how a scan flows) and the decision log in
[DECISIONS.md](../DECISIONS.md). Decisions are numbered (D1, D2 …) and referenced from code comments.

## Ground rules

- **Business logic lives in services** (`src/services/`). Operations, routes and MCP tools only translate.
- **Every input and output is a zod schema.** The same schema validates REST and MCP input, serialises output and
  generates OpenAPI. Never hand-write a JSON Schema or an OpenAPI fragment.
- **Every schema change is a migration.** Edit `src/db/schema.ts`, run `npm run db:generate`, review the SQL in
  `drizzle/`, and commit both. Hand-edit the SQL when Postgres needs a data conversion (see
  `drizzle/0002_alias_objects.sql`).
- **Provider details stay inside the adapter's folder.** Nothing outside `src/engines/<provider>/` knows an
  endpoint, a request body or a response shape.
- **No paid API calls in tests.** Adapter tests use recorded fixtures and the HTTP stub (`test/helpers/http-stub.ts`).
- **Record decisions** in `DECISIONS.md`: what, why, alternatives.
- Before committing: `npm run lint`, `npm run typecheck`, `npm test`.

## Change a model or a price

Models are configuration, not code. Each engine's default model, its token prices, its search price and the
estimate assumptions live in [`config/pricing.json`](../config/pricing.json). `OPENAI_MODEL`, `GEMINI_MODEL` and
`PERPLEXITY_MODEL` override the default. An overriding model must be listed in the pricing file, or that engine is
switched off with a reason, so the cost cap never runs on an unknown price (D27).

1. Check the provider's current docs: the model supports web search (grounding), and its price.
2. Add or update it under `engines.<engine>.models` in `config/pricing.json`, and update `asOf`.
3. Set `<ENGINE>_MODEL` in `.env`, then run `npm run smoke` with a real key.
4. Record the change in `DECISIONS.md`. Answers from different models aren't directly comparable over time, so
   note the switch date.

**Calibrate the estimate** after the first live scans: compare `answers.usage` (real tokens) and the number of
searches with `engines.<engine>.estimate` in the pricing file, and adjust the per-question assumptions.

### Cheaper OpenAI option to test: `gpt-6.2-sol`

The default `gpt-6.2-astra` ($8 / $40 per 1M tokens) is the only model the OpenAI web search guide names (D24,
D34). `gpt-6.2-sol` ($2 / $10, already in the pricing file) costs about a quarter as much. As of 2026-11-30, the
docs don't confirm that it supports the `web_search` tool. Once that's confirmed:

1. Set `OPENAI_MODEL=gpt-6.2-sol` and run `npm run smoke`.
2. Check that the smoke answer has citations and that stored answers have `searched = true`.
3. Compare a small scan against `gpt-6.2-astra` before switching.

## Add an answer engine (provider adapter)

An adapter implements `AnswerEngine` (`src/engines/types.ts`): `ask(question, { country, language })` returns a
`RawAnswer` (text, citations, model, search queries, `searched`, usage, cost, full raw response), and
`estimateCostUsd(n)` prices `n` questions before a scan. Use `src/engines/perplexity/` as the template; it is the
smallest real adapter.

1. **Read the provider's current official docs** (endpoint, request, response, errors, rate limits, pricing).
   Record the links and the date you read them in `DECISIONS.md`, as D23 does.
2. **Engine id:** add it to `ENGINE_IDS` in `src/config/env.ts` and to `engineIdEnum` in `src/db/schema.ts`, then
   `npm run db:generate` (Postgres needs `ALTER TYPE engine_id ADD VALUE`).
3. **Config:** add `<ID>_API_KEY`, `<ID>_MODEL` and `<ID>_CONCURRENCY` to the schema in `src/config/env.ts` and
   to `.env.example`, with comments.
4. **Pricing:** add an entry under `engines` in `config/pricing.json` (source URL, `defaultModel`, `models`,
   `searchCallUsd`, `estimate`) and the key in `pricingFileSchema` (`src/engines/pricing.ts`).
5. **Adapter:** create `src/engines/<id>/index.ts` (request building and `postJson` from `src/engines/http.ts`,
   which gives timeouts and retries on 429, 5xx and network errors) and `parse.ts` (response → `RawAnswer`).
   Keep the question verbatim with no system prompt (D29), set the brand's country as the search location if the
   provider documents one, and set `searched` from the response, not the request (D35). If citation URLs are
   redirects, set `citation.domain` (D32, D36).
6. **Registry:** add the factory, key, model and concurrency getters to `REAL_ENGINES` in
   `src/engines/registry.ts`. The concurrency limit and the "no key = unavailable" rule then apply automatically.
7. **Fixture and tests:** save a response body that follows the documented shape under
   `test/fixtures/<id>/` (values on `.example` domains; see `test/fixtures/README.md`) and add
   `test/adapters/<id>.test.ts`, covering the request body, parsing, cost, retries and errors. Copy
   `test/adapters/perplexity.test.ts`.
8. **Smoke:** nothing to do; `npm run smoke` picks up every configured engine.
9. **Docs:** list the engine in the README and `.env.example`, and its quirks in `docs/metrics.md` if answers
   aren't comparable (for example no location setting).

## Add an operation (REST route and MCP tool)

Every operation is defined once in `src/operations/<name>.ts`: name, an agent-facing description, one example, a zod
input, a zod output, a `run` that calls a service, and a one-line `summarize` (D54).

1. Put the business logic in a service function (`src/services/`). Operations hold no logic.
2. Add schemas to `src/schemas/` if the input or output is new. Reuse `src/schemas/common.ts` for ids, engine lists,
   numbers and dates, so the same input works in a JSON body, a query string and an MCP call. Use `z.strictObject`
   for inputs so typos are rejected.
3. Copy a small operation such as `src/operations/get-scan-status.ts`. Write the description for an agent: when to
   use it, what it returns, how it fails. Set `readOnly` honestly (agents call read-only tools freely) and
   `openWorld: true` if it calls external services or spends money. `summarize` should fit on one line and carry the
   answer an agent most likely wants.
4. Add it to `OPERATIONS` in `src/operations/index.ts`. `mcp: true` exposes it as an MCP tool with no other change
   (`src/mcp/server.ts` registers every operation in the list).
5. Add one line to `V1_ROUTES` in `src/api/routes/v1.ts`. Path parameters (`:brandId`) must be fields of the input.
   The rest of the input comes from the query string for GET and the JSON body for POST.
6. Add a test in `test/e2e/`. `rest.test.ts` already checks that every operation has a route in the OpenAPI document,
   and `mcp-http.test.ts` that every MCP operation is a tool.
7. List it in the tool table in `README.md` and, if agents should use it in the normal workflow, in
   `docs/agents.md` and `MCP_INSTRUCTIONS` (`src/mcp/server.ts`).

**An MCP-only or REST-only operation:** set `mcp: false` to keep it off MCP, or leave it out of `V1_ROUTES` to keep it
off REST.

## Add a metric

1. **Maths** in `src/metrics/compute.ts`: add the field to `ScanMetrics` and compute it in `computeMetrics` from the
   analysed rows (succeeded and extracted; `analysedOnly`). If it should be compared between scans, add it to
   `MetricsDelta` and `diffMetrics`. Keep the function pure.
2. **Data:** if it needs a field the metrics don't load yet, add it to `MetricsAnswerRow` and to the query in
   `src/services/metrics.ts`. If it needs a new fact per answer (for example "recommended" vs "mentioned"), add a
   column to `extractions`, produce it in `src/extraction/extract.ts`, and bump `EXTRACTOR_SCHEMA_VERSION` so old
   and new extractions are told apart.
3. **Output schema:** add the field to `ScanMetricsOut` in `src/schemas/insights.ts`. REST, OpenAPI and MCP pick it
   up from there. Update the `summarize` line in `src/operations/get-metrics.ts` only if it belongs in the one-line
   summary.
4. **Tests:** unit tests in `test/unit/metrics.test.ts` with hand-built rows, including the empty case (rates are
   `null` with no analysed answers, never `0`).
5. **Docs:** define it in `docs/metrics.md`, with its limits.

## Change extraction

Detection rules are in `src/extraction/detect.ts` (D40), URL normalisation in `src/extraction/domains.ts` (D41), and
the LLM judge (prompt, providers, merge rules) in `src/extraction/llm/` and `src/extraction/extract.ts` (D42).

When a change alters results, bump `EXTRACTOR_SCHEMA_VERSION` in `src/extraction/extract.ts`. Extractions are unique
per `(answer_id, extractor_version)` and metrics read the newest one, so the old results stay for comparison.

**Re-running extraction on past scans** is not built yet. The pieces exist: raw answers are stored, and
`ScanRun.extractMissing` in `src/scans/runner.ts` already extracts stored answers that have no extraction. A
re-extraction command would load a scan's answers and call `ctx.extractor` for each, inserting rows with the new
version. Add it as a CLI in `src/cli/` or as an operation.

## Add a background job type

The queue (`src/queue/`) is generic: a job has a `type`, a JSON `payload`, attempts and a run-after time.

1. Write a handler `{ run(job), onFinalFailure?(job, error) }` (see `scanJobHandler` in `src/scans/job.ts`).
2. Register it under its type in `createAppWorker` (`src/scans/job.ts`).
3. Enqueue with an insert into `jobs` (see `runScan` in `src/services/scans.ts`), inside the same transaction as the
   data it acts on.

Handlers must be safe to run twice: a crashed worker's job is claimed again after `JOB_LEASE_MS`.

---

## "Later" features

None of these are built. Each has a seam in the code so it can be added without reshaping anything.

### Webhooks

**Seam:** the scan runner emits `scan.finished` on `ctx.events` (`src/scans/events.ts`) with
`{ scanId, brandId, seq, status, stopReason, actualCostUsd }`.

1. Table `webhook_subscriptions` (url, secret, event types, active) in `src/db/schema.ts` and a migration.
2. Operations `create_webhook`, `list_webhooks`, `delete_webhook` (`src/operations/`, a service in `src/services/`).
3. In `src/main.ts` (and `src/cli/mcp-stdio.ts`), subscribe to `ctx.events.on('scan.finished', …)` and **enqueue a
   `webhook.deliver` job** per subscription rather than POSTing inline, so delivery gets the queue's retries and
   survives restarts.
4. Handler: POST the payload with an HMAC signature header made from the subscription's secret, and a timeout.
   Never log the secret.

The event fires in the process that ran the scan, so every worker process must subscribe.

### Scheduled scans

**Seam:** `runScan(ctx, { brandId, engines, questionIds, triggeredBy })` in `src/services/scans.ts` does everything
a scheduled run needs, including the cost cap.

1. Add `'schedule'` to `triggeredByEnum` in `src/db/schema.ts` (migration: `ALTER TYPE triggered_by ADD VALUE`) and
   to `OperationMeta.via` if schedules are managed through operations.
2. Table `schedules` (brandId, cron expression or interval, engines, active, `next_run_at`).
3. A `schedule.tick` job that re-enqueues itself (for example every minute): it claims due schedules with
   `FOR UPDATE SKIP LOCKED`, calls `runScan` for each, and sets `next_run_at`. Using the queue avoids a second
   timer system and works with several processes.
4. Operations to create, list and pause schedules.

A refused scan (`cost_cap_exceeded`, `no_engines_available`) should be recorded on the schedule, not retried in a
loop.

### Monthly spend cap

**Seam:** `runScan` in `src/services/scans.ts` computes the estimate and checks `MAX_SCAN_COST_USD` before inserting
anything.

1. Env `MAX_MONTHLY_COST_USD` in `src/config/env.ts` and `.env.example` (empty = no monthly cap).
2. In `runScan`, before the insert: sum `scans.actual_cost_usd` (and `estimated_cost_usd` for scans still queued or
   running) for scans created this calendar month, decide the time zone explicitly, and refuse with a new
   `AppError` code (for example `monthly_cap_exceeded`, mapped to 422 in `src/errors.ts`) if the sum plus this
   estimate is over the cap.
3. Show `monthToDateUsd` and the monthly cap in the estimate output (`src/schemas/scans.ts`), so agents see it
   before they run.
4. Optionally extend the runner's spend guard (`src/scans/runner.ts`) to stop a scan at the monthly cap too, using
   `stop_reason` (add a value to `scanStopReasonEnum`).

### Scan-to-scan comparison tools

**Seam:** `get_metrics` already returns `change` (deltas against the previous finished scan) with `comparable`
flags, and `diffMetrics` in `src/metrics/compute.ts` compares any two `ScanMetrics`.

- **Compare two chosen scans:** an operation `compare_scans { scanIdA, scanIdB, engines?, category? }` that loads
  both through `src/services/metrics.ts` and returns both metrics and `diffMetrics`.
- **Per-question changes** ("which questions lost the brand?"): load both scans' answers joined to extractions by
  `(question_id, engine)` and list the questions whose `brand_mentioned` or position changed. Put the query in a new
  service and the comparison in a pure function next to `computeMetrics`.
- **Source changes:** compare two `get_cited_sources` results by domain.

Only compare scans that asked the same questions on the same engines, or say clearly when they didn't (use the
`comparable` logic in `src/services/metrics.ts`).

### Repeated samples per question

**Seam:** `answers` already has `sample_index` (default 0), and it is part of the unique key
`(scan_id, question_id, engine, sample_index)`.

1. Add `samples` (default 1, with a sensible maximum) to the scan request (`src/schemas/scans.ts`) and store it on
   `scans` (migration).
2. Multiply the estimate by `samples` in `estimateScanCost` (`src/services/scans.ts`), so the cost cap still holds.
3. In `src/scans/runner.ts`, loop `sampleIndex` from 0 to `samples − 1`, and make the "already answered" check use
   the full key, not just `(question, engine)`.
4. Metrics: decide whether a rate is per answer (simplest; today's maths works unchanged) or per question (mentioned
   in at least k of n samples). Per-question stability is the main reason to sample, so consider adding it as a new
   metric (see [Add a metric](#add-a-metric)).

Answers vary between runs, so repeated samples are the honest way to report "how often" rather than "once".

## Where else to look

| Topic                                        | File                      |
| -------------------------------------------- | ------------------------- |
| Every design decision and why                | `DECISIONS.md`            |
| How the modules fit together                 | `docs/architecture.md`    |
| Agent workflow and example tool calls        | `docs/agents.md`          |
| Metric definitions and limits                | `docs/metrics.md`         |
| What was verified, what wasn't, live testing | `docs/handover.md`        |
| Fixture provenance                           | `test/fixtures/README.md` |
