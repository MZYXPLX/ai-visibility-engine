# AI Visibility Engine: build spec

You are building the **MVP of the AI Visibility Engine** for Abdullah Fawad. Vivid Ads (an Australian signage printer, vividads.com.au) is the first user. Abdullah delivers the MVP as a GitHub repo. Vivid Ads' own AI coding agents will then develop it further and connect it to their other systems, and the engine will run on their server.

That means two things matter as much as the features: **the core loop must work end to end**, and **the code must be easy for other developers and AI agents to understand and extend**. Prefer clear structure, small modules, strong types and good docs over clever code or extra features.

Abdullah owns every product and architecture decision. Where this spec says **ASK**, stop and ask him. Log every decision you make in `DECISIONS.md` (what, why, alternatives considered).

## What it does

Given a brand, its competitors and a set of buyer questions, the engine asks AI answer engines (ChatGPT, Gemini, Perplexity) those questions with web search on. It stores every answer, extracts structured facts from each one, and reports how visible the brand is over time:

- Is the brand mentioned? How high in the answer?
- Which competitors are mentioned instead?
- Which websites does the AI cite, and is the brand's own site among them?
- What is the tone toward the brand?

## Scope

**In scope (MVP):** brands, competitors, questions, scans, answers, extraction, core metrics, a REST API, a minimal MCP server, a per-scan cost cap, Docker and docs.

**Later, not in the MVP** (design for them, don't build them): webhooks, scheduled scans, a monthly spend cap, scan-to-scan comparison tools, repeated samples per question. Leave a clear seam for each and list them in `docs/extending.md`.

**Out of scope (their agents handle these):** Shopify, Google Analytics, Search Console, Yotpo, Google Business Profile, Merchant Center, dashboards or any UI, content drafting, and technical site audits. Do not add integrations with any of these.

The engine is **multi-brand**: nothing is hard-coded to Vivid Ads. Vivid Ads is set up through configuration and the API.

## Stack

- Node.js 22 LTS, TypeScript (strict), ESM
- Fastify for the REST API, with an OpenAPI spec served at `/docs`
- zod for every input and output schema; the same schemas generate the OpenAPI spec and the MCP tool schemas, so they can never drift apart
- PostgreSQL with Drizzle ORM and committed migrations
- MCP server using the official `@modelcontextprotocol/sdk`, with Streamable HTTP transport (primary) and stdio (for local agents)
- A database-backed job queue with an in-process worker (no Redis)
- pino for structured logs
- Vitest for tests
- Docker and docker-compose (app + Postgres) for deployment

Check current stable versions with `npm view` before installing. Pin them.

## Data model (starting point)

- **Brand:** id, name, aliases[], domains[], country (default AU), language (default en), createdAt
- **Competitor:** id, brandId, name, aliases[], domains[]
- **Question:** id, brandId, text, category, tags[], active, createdAt. Questions are never hard-deleted, only deactivated, so history stays comparable.
- **Scan:** id, brandId, status (queued, running, completed, partial, failed), engines[], questionCount, estimatedCostUsd, actualCostUsd, triggeredBy (api, mcp), startedAt, finishedAt
- **Answer:** id, scanId, questionId, engine, model, sampleIndex, rawText, citations (JSON: url, title), searchQueries (if the provider returns them), latencyMs, costUsd, error
- **Extraction:** id, answerId, brandMentioned, brandPosition (1 = first brand named, null if absent), brandCited (brand domain among citations), sentiment (positive, neutral, negative, not_mentioned), competitorsMentioned (JSON: competitorId, position), citedDomains[], extractorVersion
(No Schedule or WebhookSubscription tables in the MVP.)

Always store the raw answer. Extraction can then be re-run later with an improved extractor without paying for new AI calls.

## Answer engine adapters

One adapter per provider, behind one interface:

```ts
interface AnswerEngine {
  id: 'openai' | 'gemini' | 'perplexity';
  ask(question: string, opts: { country: string; language: string }): Promise<RawAnswer>;
  estimateCostUsd(questionCount: number): number;
}
```

`RawAnswer` holds the text, citations, model, search queries (when available), token usage and cost.

- **OpenAI:** Responses API with the web search tool.
- **Gemini:** Gemini API with Grounding with Google Search; citations come from the grounding metadata.
- **Perplexity:** its current search-grounded API.

**Before writing each adapter, read the provider's current official docs.** Do not rely on memory: endpoints, model names and pricing change. Perplexity in particular has been moving from Sonar Chat Completions to a newer API. Note the doc version and date in DECISIONS.md. Model names are configuration, not code.

**No live API keys are available during the build.** Abdullah will not test against the real providers; Vivid Ads will do that after handover. So:

- Build each adapter strictly from the provider's official docs and API reference. Record test fixtures from the documented response examples, not invented shapes.
- Add a fourth adapter, `mock`, that returns realistic, deterministic answers with citations (some mentioning the brand, some competitors, some neither). With `ENGINES=mock`, the whole system runs end to end with no keys: scans, extraction, metrics, REST and MCP.
- Keep every provider-specific detail (endpoint, request body, response parsing) inside its adapter, so a fix after live testing touches one file.

Each adapter: a timeout, retries with exponential backoff on 429 and 5xx, a per-provider concurrency limit, and the location set to the brand's country where the API supports it. One failed answer never fails the whole scan: it is stored with its error, and the scan finishes as `partial`.

## Extraction

Two layers:

1. **Deterministic first:** detect the brand and each competitor in the answer text by name, alias and domain (case-insensitive, word boundaries), and in the citations by domain. This is the source of truth for "mentioned" and "cited".
2. **LLM second:** a small, cheap model with structured output (a zod schema) for position order and sentiment only. If it disagrees with the deterministic layer about whether the brand is mentioned, the deterministic result wins; log the disagreement.

Normalise cited URLs to registrable domains (for example `www.example.com.au` becomes `example.com.au`).

## Metrics

Computed per scan, filterable by engine, category and date range:

- **Mention rate:** share of answers that mention the brand
- **Average position** when mentioned
- **Share of voice:** brand mentions compared with each competitor's
- **Citation rate:** share of answers citing the brand's own domain
- **Top cited domains**, with counts
- **Sentiment breakdown**
- **Change vs the previous scan**

## Agent interface (MCP), minimal

A thin layer over the same service functions the REST API uses. Tools, each with a clear description written for an AI agent and one example:

- `list_brands`, `create_brand`
- `add_questions` (bulk), `list_questions`
- `estimate_scan_cost`
- `run_scan`: asynchronous; returns a scanId immediately
- `get_scan_status`
- `get_metrics`
- `get_cited_sources`

Tool results are compact, structured JSON with a one-line summary, so agents spend few tokens. Adding a tool later must take one small file; document how in `docs/extending.md`.

## REST API

The same operations as the MCP tools, under `/v1`, with the OpenAPI spec at `/docs`, plus `GET /health`. Auth: an API key in the `Authorization: Bearer` header from an environment variable, required on both REST and MCP HTTP. ASK Abdullah before adding any other auth.

## Cost and safety controls

- `estimate_scan_cost` before any scan; `run_scan` refuses if the estimate is above `MAX_SCAN_COST_USD` (env, default 5).
- Never log API keys or other secrets.
- Validate every input with zod.

## Configuration

`.env.example` lists every variable with a comment and no real values: `DATABASE_URL`, `API_KEY`, the provider API keys, model names per provider, `MAX_SCAN_COST_USD`, `LOG_LEVEL`, `PORT`. An engine with no API key set is simply unavailable, not an error.

`examples/vivid-ads.json` contains an example brand setup (name, domains, placeholder competitors and 10 sample buyer questions), clearly marked as placeholders to be replaced with the real list.

## Tests

- Unit tests for deterministic detection (names, aliases, domains, word boundaries), URL normalisation, metrics maths and cost estimates.
- Adapter tests against recorded fixtures. No live API calls in the test suite.
- One opt-in live smoke script (`npm run smoke`) that runs a single question against each configured engine and prints a clear pass or fail per provider. Vivid Ads runs it after handover; it is not run during the build.
- An end-to-end test using the `mock` engine: create a brand, add questions, run a scan, read metrics through both REST and MCP.
- `npm run lint`, `npm run typecheck` and `npm test` pass before every checkpoint.

## Docs

- `README.md`: what it does, setup with `docker compose up`, migrations, environment variables, and connecting an agent over MCP (HTTP and stdio) and REST, with copy-paste examples.
- `docs/agents.md`: the recommended agent workflow (create brand, add questions, estimate, run scan, poll status, read metrics), with example tool calls and responses.
- `docs/metrics.md`: what each metric means and its limits. AI answers vary between runs and differ slightly from the consumer apps; say so plainly.
- `docs/architecture.md`: the modules, how a scan flows through them, and where each responsibility lives.
- `docs/handover.md`: what was verified (unit tests, fixture tests, the mock end-to-end test) and what was **not** (calls to the real OpenAI, Gemini and Perplexity APIs), the exact steps to run the smoke test with real keys, and where to look if an adapter fails.
- `docs/extending.md`: how to add a provider adapter, an MCP tool, a metric and each "later" feature, with the files to touch. This is what their agents will read first.

## Build order and checkpoints

1. Scaffold, config, schema, migrations, docker-compose, health endpoint. **Checkpoint: ASK Abdullah to review the schema.**
2. The mock adapter first, then the three real adapters one at a time, each after reading the provider's current docs, with fixtures and the smoke script. **Checkpoint: ASK Abdullah to review the adapters and the docs links you used.**
3. Extraction and metrics, with tests.
4. Scan runner, job queue and cost cap.
5. REST API with OpenAPI.
6. Minimal MCP server (HTTP and stdio). **Checkpoint: ASK Abdullah to connect a test agent (for example Claude Code) to it, using the mock engine.**
7. Docs, a clean `docker compose up` from a fresh clone, and a final run of all tests. **Checkpoint: ASK Abdullah to review before he hands over the repo.**

## Never

- Never add integrations that are out of scope.
- Never commit secrets or `.env` files with values.
- Never call paid APIs in the automated test suite.
- Never invent provider endpoints, model names or prices; check the official docs.
- Never mark a checkpoint done without running the tests.
