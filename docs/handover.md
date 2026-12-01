# Handover

This document is for the Vivid Ads team and their agents taking over the AI Visibility Engine MVP. It says
plainly what was verified during the build, what was **not**, how to run the first live test, what it costs to run,
and where to look when something fails.

> **Keep the status table current.** As of 2026-12-01, everything that can be checked without provider API keys
> has been checked. What remains is live: the provider calls and the LLM judge (the last two rows).

## Verification status

| Check                                                                      | Status           | How                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit tests: detection, URL normalisation, metrics maths, cost, config      | **Verified**     | `npm test` (Vitest)                                                                                                                                                                     |
| Adapter tests against fixtures (OpenAI, Gemini, Perplexity, both judges)   | **Verified**     | Fixtures follow the providers' documented shapes; no network                                                                                                                            |
| End-to-end with the `mock` engine: brand → questions → scan → metrics      | **Verified**     | Through REST (`test/e2e/rest.test.ts`) and MCP over HTTP and stdio                                                                                                                      |
| Cost cap: refusal before a scan, and stop during a scan                    | **Verified**     | `test/e2e/estimate.test.ts`, `test/e2e/scans.test.ts`                                                                                                                                   |
| Job queue: retries, crashed-job lease recovery, concurrent workers         | **Verified**     | `test/e2e/queue.test.ts`                                                                                                                                                                |
| Compiled server (`dist/`) over HTTP: REST, MCP, auth, logs free of secrets | **Verified**     | curl against `node dist/main.js` with the mock engine (steps 5–7)                                                                                                                       |
| `npm run seed:example`, run twice (second run changes nothing)             | **Verified**     | CLI against PGlite, and `test/e2e/seed-example.test.ts`                                                                                                                                 |
| `npm run lint`, `npm run typecheck`, `npm test`                            | **Verified**     | 20 test files, 145 tests, all passing on 2026-12-01                                                                                                                                     |
| Fresh clone → `docker compose up` → health, seed, mock scan                | **Verified**     | 2026-12-01, Docker 29.10.1, Compose 5.8.1: both containers healthy, seed and a 10-answer mock scan, MCP lists its tools, 401 without the key. Steps below.                              |
| e2e suite against the Docker Postgres (`TEST_DATABASE_URL`)                | **Verified**     | 2026-12-01: 20 files, 145 tests passing (re-run after D65–D71) on the compose Postgres 17 (one temporary database per test app, D62).                                                   |
| A real agent (Claude Code) connected over MCP                              | **Verified**     | 2026-12-01: Claude Code, connected over Streamable HTTP with a project `.mcp.json`, ran the whole workflow on the mock engine with no errors. Its feedback led to D65–D71. Steps below. |
| **Live calls to OpenAI, Gemini and Perplexity**                            | **Not verified** | No API keys were available during the build. Run the smoke test below first.                                                                                                            |
| **Live LLM judge (OpenAI `gpt-6-luna`, Gemini `gemini-3.1-flash-lite`)**   | **Not verified** | Same reason. The Gemini structured-output request is the least certain (D42).                                                                                                           |

What "verified against fixtures" means: each adapter builds the request the provider's docs describe and parses the
response shape the docs describe. It does **not** prove that the live API returns that shape, accepts that request,
or charges what `config/pricing.json` says. Only live calls can. The docs used, and the date they were read, are
listed in [DECISIONS.md](../DECISIONS.md) D23.

## Running costs

With the committed prices and estimate assumptions (`config/pricing.json`, as of 2026-11-30), one scan of **50
questions on all three engines costs about $12.44**:

| Line                     | Model              | Per question | 50 questions |
| ------------------------ | ------------------ | ------------ | ------------ |
| OpenAI answers           | `gpt-6.2-astra`    | $0.176       | $8.80        |
| Gemini answers           | `gemini-3.8-flash` | $0.0615      | $3.08        |
| Perplexity answers       | `perplexity/sonar` | $0.010       | $0.50        |
| Extraction (150 answers) | `gpt-6-luna`       | $0.0004      | $0.06        |
| **Total**                |                    |              | **≈ $12.44** |

(An earlier note in DECISIONS.md D48 rounded this to $12.46, from Gemini rounded up to $0.062 per question; the
engine's own estimate is $12.435.)

| Rhythm       | Per month (one brand, 50 questions, 3 engines) |
| ------------ | ---------------------------------------------- |
| Monthly scan | ≈ $12                                          |
| Weekly scan  | ≈ $54                                          |
| Daily scan   | ≈ $375                                         |

Caveats:

- **These are estimates, not measured costs.** The tokens and searches per question are assumptions (D27).
  After the first live scans, compare `scans.estimated_cost_usd` with `scans.actual_cost_usd`, and the stored
  `answers.usage`, and adjust the `estimate` blocks in `config/pricing.json`.
- **OpenAI is about 70% of the cost.** `gpt-6.2-sol` would cost about a quarter as much, once its web search support
  is confirmed ([extending.md](extending.md#cheaper-openai-option-to-test-gpt-62-sol)). Dropping an engine from a scan
  (`engines`) cuts its line entirely.
- The prices are conservative: Gemini's promotional price until 2026-12-31 and its 5,000 free monthly searches are
  ignored, as are cache discounts.
- Hosting (one small Node container and Postgres) is extra.
- `MAX_SCAN_COST_USD` (default $15) refuses any scan whose estimate is above it, and stops a running scan whose real
  spend reaches it. There is no monthly cap yet ([extending.md](extending.md#monthly-spend-cap)).

## First live test, step by step

Run these on a machine with Node 22+ (or inside the Docker container, see the end of this section).

1. **Configure keys.** Copy `.env.example` to `.env` and set `API_KEY` (16+ characters) and the provider keys you
   have: `OPENAI_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY`. Leave `ENGINES=openai,gemini,perplexity`.
   An engine without a key is skipped, not an error.
2. **Run the smoke test.** It asks one question per configured engine and costs a few cents in total:

   ```bash
   npm ci
   npm run smoke
   ```

   Expected output, one line per engine:

   ```
   PASS  openai     model=… 8123ms chars=2140 citations=6 queries=2 cost=$0.1520
         first citation: https://…
         answer: …
   ```

   - `PASS`: the call worked and returned citations.
   - `WARN`: the call worked but returned no citations, so web search may not have run. For OpenAI, try
     `OPENAI_SEARCH_MODE=required`.
   - `FAIL`: the call failed. The message includes the HTTP status and the provider's error text. See
     [If an adapter fails](#if-an-adapter-fails).
   - `SKIP`: no key, or the model isn't priced in `config/pricing.json`.

   Optional: `SMOKE_QUESTION="…"` and `SMOKE_COUNTRY=AU`.

3. **Check the LLM judge.** Run a small real scan (two or three questions on one engine) and look for
   `extractor_version` values like `1+openai:gpt-6-luna` in `extractions`. `1+deterministic` on a successful
   answer means the judge failed and extraction fell back; the log has a warning saying why.
4. **Run the real setup.** Replace the placeholders in `examples/vivid-ads.json` (or a copy) with the real
   competitors and questions, load it with `npm run seed:example -- path/to/file.json`, estimate, and run the
   first full scan.
5. **Compare cost.** Check `actualCostUsd` against `estimatedCostUsd` in `get_scan_status`, against the providers'
   billing dashboards, and calibrate `config/pricing.json`.
6. **Save real responses as fixtures.** Every live response is stored in `answers.raw_response`. Copy one per
   provider (remove anything sensitive) into `test/fixtures/<provider>/` and add a test, so the suite checks the real
   shape from then on.

**Inside Docker:** `docker compose exec app node dist/cli/smoke.js` runs the same smoke test with the container's
configuration.

## Docker check

This was run on 2026-12-01 with every step passing, and can be repeated after any change. On Windows
(PowerShell), from an empty folder:

```powershell
git clone "C:\Claude Shenanigans\ai-visibility-engine" ave-fresh
cd ave-fresh
```

Create `.env` with a random API key and the mock engine (written without a byte-order mark, which compose rejects):

```powershell
$lines = (Get-Content .env.example) -replace '^API_KEY=$', "API_KEY=$([guid]::NewGuid().ToString('N'))" -replace '^ENGINES=.*', 'ENGINES=mock' -replace '^EXTRACTOR_PROVIDER=.*', 'EXTRACTOR_PROVIDER=mock'
[IO.File]::WriteAllLines("$PWD\.env", $lines)
```

**If port 5432 or 3000 is already taken** (for example by a local PostgreSQL service), choose other host ports by
adding them to `.env` (for example `POSTGRES_PORT=55432`, `APP_PORT=3001`) and use those ports in the commands
below. The build machine has a PostgreSQL 13 service on 5432, so the check ran with `POSTGRES_PORT=55432`.

```powershell
docker compose up --build -d
```

```powershell
docker compose ps
```

Both services should show `healthy` after about 20 seconds. Then:

```powershell
curl.exe -s localhost:3000/health
```

```powershell
docker compose exec app node dist/cli/seed-example.js
```

Run a mock scan through REST and read the metrics:

```powershell
$key = (Select-String -Path .env -Pattern '^API_KEY=(.+)$').Matches[0].Groups[1].Value; $h = @{ Authorization = "Bearer $key" }; $brand = (Invoke-RestMethod http://localhost:3000/v1/brands -Headers $h).brands[0]; $scan = Invoke-RestMethod http://localhost:3000/v1/scans -Method Post -Headers $h -ContentType 'application/json' -Body (@{ brandId = $brand.id } | ConvertTo-Json); Start-Sleep 5; Invoke-RestMethod "http://localhost:3000/v1/scans/$($scan.scanId)" -Headers $h; Invoke-RestMethod "http://localhost:3000/v1/brands/$($brand.id)/metrics" -Headers $h | ConvertTo-Json -Depth 10
```

(Windows PowerShell 5.1 needs the `http://` prefix on every URL, unlike curl.)

Expected: the scan's `status` is `completed` with `answered: 10`, and the metrics show a mention rate, share of voice
and top cited domains.

Then run the whole test suite against the compose Postgres (from a folder with `npm ci` done, for example the
original repository). Each test app creates and drops its own temporary database there (D62). Use your
`POSTGRES_PORT` if you changed it:

```powershell
$env:TEST_DATABASE_URL = 'postgres://visibility:visibility@127.0.0.1:5432/visibility'; npm test; Remove-Item Env:TEST_DATABASE_URL
```

Clean up (this deletes the compose database volume):

```powershell
docker compose down -v
```

On Linux the same steps are `cp .env.example .env` (then edit it), `docker compose up --build -d`,
`curl -s localhost:3000/health`, and `TEST_DATABASE_URL=postgres://visibility:visibility@127.0.0.1:5432/visibility npm test`.

## Real agent over MCP

With the server running on the mock engine (`npm run dev` or `docker compose up`), connect Claude Code:

```bash
claude mcp add --transport http ai-visibility http://localhost:3000/mcp --header "Authorization: Bearer <API_KEY>"
```

Then ask it to follow the workflow in [agents.md](agents.md): "List the brands, estimate a scan for Vivid Ads, run
it, wait for it to finish and summarise the metrics." Check that it finds the 13 tools, that results start with a
one-line summary, and that a wrong argument comes back as a readable tool error. The stdio variant is in the
[README](../README.md#connect-an-agent-over-mcp).

## If an adapter fails

Each provider's code is in one folder. A fix after live testing should touch only that folder (and perhaps
`config/pricing.json`).

| Provider   | Request                                     | Parsing and cost                   | Fixture                                                   |
| ---------- | ------------------------------------------- | ---------------------------------- | --------------------------------------------------------- |
| OpenAI     | `src/engines/openai/index.ts`               | `src/engines/openai/parse.ts`      | `test/fixtures/openai/web-search-response.json`           |
| Gemini     | `src/engines/gemini/index.ts`               | `src/engines/gemini/parse.ts`      | `test/fixtures/gemini/grounded-response.json`             |
| Perplexity | `src/engines/perplexity/index.ts`           | `src/engines/perplexity/parse.ts`  | `test/fixtures/perplexity/agent-web-search-response.json` |
| LLM judge  | `src/extraction/llm/openai.ts`, `gemini.ts` | same files, schema in `verdict.ts` | `test/adapters/judges.test.ts`                            |

By symptom:

| Symptom                                        | Likely cause and where to look                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `HTTP 401` / `403`                             | Wrong key, or the key lacks access to the model. Check `.env`.                                                     |
| `HTTP 404`                                     | Model name or endpoint changed. Check the provider's model list; update `config/pricing.json` or `<ENGINE>_MODEL`. |
| `HTTP 400` naming a field                      | The request body doesn't match the live API. Fix `build…Request` in the adapter's `index.ts` and its test.         |
| `HTTP 429` after retries, `insufficient_quota` | Billing or quota on the provider account. Lower `<ENGINE>_CONCURRENCY` for rate limits.                            |
| Timeouts                                       | Raise `ENGINE_TIMEOUT_MS` (default 90 s). Search-grounded answers can be slow.                                     |
| PASS but no citations, or `searched = false`   | Search didn't run. OpenAI: `OPENAI_SEARCH_MODE=required`. Others: check the tool config in `index.ts`.             |
| An error like `openai: no answer text (…)`     | The response shape differs from the docs. Compare the stored `raw_response` with `parse.ts`.                       |
| Cost far from the provider's bill              | Token or search price in `config/pricing.json`, or the usage fields read in `parse.ts`.                            |
| Gemini cited domains all unknown               | Source titles aren't domains in live data (D36). Check `groundingChunks[].web.title` in `raw_response`.            |
| Judge always falls back to `1+deterministic`   | Read the warning in the log. For Gemini, the structured-output field names (D42) are the first suspect.            |

Useful queries (Postgres):

```sql
-- Failed calls in the latest scans, with the provider's error text
select s.seq, a.engine, a.error from answers a join scans s on s.id = a.scan_id
where a.error is not null order by s.seq desc, a.engine limit 20;

-- The full provider response for one answer, to compare with parse.ts
select raw_response from answers where id = '<answerId>';

-- Which extractor produced each extraction in a scan
select e.extractor_version, count(*) from extractions e join answers a on a.id = e.answer_id
where a.scan_id = '<scanId>' group by 1;
```

The server log (JSON, via pino) has a warning for every retry and every judge fallback, tagged with `scanId`.
Keys are redacted.

## Known limits

- AI answers vary between runs and differ from the consumer apps; see [metrics.md](metrics.md#read-this-first-ai-answers-are-not-stable).
- Gemini answers aren't localised (no documented location setting); questions carry the location instead (D39).
- Gemini citation URLs are Google redirect links; the source domain comes from the title (D25, D36).
- Perplexity citations come from `search_results` when the answer has no URL annotations, which may count a few more
  sources than a user would see (D26).
- Position counts only tracked businesses (the brand and its configured competitors), not every business named (D8).
- One answer per question per engine per scan; repeated samples are a "later" feature.
- Auth is one shared API key. Put the server behind HTTPS (a reverse proxy) before exposing it beyond a private
  network.
- The compose database password defaults to `visibility`, which is fine for a database published only on
  127.0.0.1. On a server, set `POSTGRES_PASSWORD` (and ideally `POSTGRES_USER`) in `.env` before the first
  `docker compose up`; Postgres only reads them when it creates the data volume.
- The mock engine's results are labelled `isMock: true` and `MOCK DATA:` (D65). Remove `mock` from `ENGINES` on
  the production server so it can't be used by mistake.

## Where to go next

- [extending.md](extending.md): how to add a provider, an MCP tool, a metric, and the "later" features.
- [architecture.md](architecture.md): the modules and how a scan flows through them.
- [DECISIONS.md](../DECISIONS.md): every design decision, with the reasons and alternatives.
