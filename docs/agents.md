# Using the engine from an AI agent

This is the recommended workflow for an agent (Claude Code, Claude Desktop, or your own) that talks to the engine
over MCP. The REST API offers the same 13 operations with the same inputs and outputs (see the
[table in the README](../README.md#rest-api)), so the workflow is identical there.

Every example response below is real output from the built server with the mock engine and the example brand from
`npm run seed:example`. Long JSON is trimmed with `…`.

## How results look

Every tool result is one text block:

1. **A one-line summary.** Often that's all an agent needs.
2. **The full result as compact JSON** on the next line. It is byte-for-byte the same JSON the REST API returns.

Errors are tool errors (`isError: true`). The first line is `Error (<code>): <message>` and the second is
`{ "error": { "code", "message", "details" } }`. The codes are listed in [Errors](#errors).

Conventions:

- Rates are between 0 and 1 (`0.8` = 80%). Positions start at 1 (1 = the first tracked brand named).
- Timestamps are ISO 8601 (UTC). Ids are UUIDs.
- Inputs accept shorthands: an alias or question can be a plain string, and `engines` can be an array or
  `"openai,gemini"`.
- Unknown argument names are rejected, so a typo is an error rather than silently ignored.

## Mock data is labelled

The `mock` engine makes up answers so the engine can be tried without API keys. **Its results are not real
visibility data.** Every scan, estimate, metrics and sources result that includes mock-engine answers has
`"isMock": true`, and its one-line summary starts with `MOCK DATA:`. Never report such a result as a finding about
a real brand. `list_engines` shows which engines a server has and whether each one is the mock.

## The workflow

```
list_engines → list_brands ─┬─ brand exists ─────────────────────────────┐
                            └─ create_brand (with competitors) ─┐        │
                                                                ▼        ▼
                                              add_questions → estimate_scan_cost → run_scan
                                                                                      │
                                       get_scan_status (see "Poll the status") ◄──────┘
                                                │ completed | partial | failed
                                                ▼
                                  get_metrics, get_cited_sources
```

### 1. See which engines this server can use

```text
// list_engines {}
Available: mock (MOCK, test data only). Unavailable: openai: not enabled on this server (ENGINES setting); gemini: not enabled on this server (ENGINES setting); perplexity: not enabled on this server (ENGINES setting).
{"engines":[{"id":"openai","available":false,"isMock":false,"model":"gpt-6.2-astra","reason":"not enabled on this server (ENGINES setting)"},…,{"id":"mock","available":true,"isMock":true,"model":"mock-1","reason":null}]}
```

On a server with real keys, `openai`, `gemini` and `perplexity` show `available: true`. An engine that is enabled
but has no key shows `reason: "no API key set (OPENAI_API_KEY)"`; only the server's operator can fix that.

### 2. Find or create the brand

Then `list_brands`: brand names are unique, so creating one that exists fails with `conflict` (and the error's
`details.brandId` gives you the existing id).

```text
// list_brands {}
1 brand: Vivid Ads
{"brands":[{"id":"71cd35f6-012e-4d99-bc72-022f5db95595","name":"Vivid Ads","aliases":[],"domains":["vividads.com.au"],"country":"AU","language":"en","createdAt":"…","competitorCount":3,"activeQuestionCount":10,"latestScan":null}]}
```

If it's missing, create it with its competitors in one call (all or nothing):

```json
// create_brand
{
  "name": "Vivid Ads",
  "domains": ["vividads.com.au"],
  "country": "AU",
  "competitors": [
    { "name": "Competitor One", "domains": ["competitor-one.example"] },
    { "name": "Competitor Two", "domains": ["competitor-two.example"] }
  ]
}
```

- **`domains`** are the websites the business owns. They decide whether the brand is "cited", and a domain
  written in an answer also counts as a mention.
- **`aliases`** are other names the business is known by. Avoid generic single words: matching is
  case-insensitive, so an alias "Vivid" would also count "vivid colours". If you need a short alias, use
  `{ "value": "Vivid", "caseSensitive": true }`.
- **`country`** (default `AU`) localises web search where the engine supports it:

  | Engine     | Uses the country?                                                       |
  | ---------- | ----------------------------------------------------------------------- |
  | OpenAI     | Yes, as the web search location.                                        |
  | Perplexity | Yes, as the search location its docs describe (not yet tested live).    |
  | Gemini     | No. Its API has no location setting, so put the place in each question. |

Use `get_brand` to see a brand's competitors, and `add_competitors` to add more later.

### 3. Add buyer questions

Write questions the way a buyer would ask an AI assistant, and **put the location in the wording** ("in
Melbourne"), because Gemini answers are not localised to the brand's country.

```json
// add_questions
{
  "brandId": "71cd35f6-012e-4d99-bc72-022f5db95595",
  "questions": [
    {
      "text": "Who is the best place to get custom pull-up banners printed in Melbourne?",
      "category": "banners",
      "tags": ["melbourne"]
    },
    "Who prints corflute signs for real estate agents in Brisbane?"
  ]
}
```

```
Added 2 questions; skipped 0 duplicates.
{"created":[…],"skipped":[]}
```

- Up to 200 questions per call. Wording already active for the brand is **skipped and reported**, so resending
  a whole list is safe.
- **Wording can never be edited.** To change a question, call `deactivate_question` and add the new wording.
  History stays attached to the old question, so trends stay honest.
- **Keep category names consistent.** `category` (default `general`) is what `get_metrics` filters by, and it
  matches exactly: "banners" and "Banners" are two categories. Check the existing ones with `list_questions` and
  reuse them.

`list_questions` shows the active questions (`active: "all"` or `false` for retired ones).

### 4. Estimate the cost

Real engines cost real money. Always estimate first; it makes no AI calls.

```text
// estimate_scan_cost { "brandId": "71cd35f6-012e-4d99-bc72-022f5db95595" }
MOCK DATA: 10 questions × 1 engine (mock) ≈ $0.00, within the per-scan cost limit of $15.00. Not running: openai: not enabled on this server (ENGINES setting); gemini: not enabled on this server (ENGINES setting); perplexity: not enabled on this server (ENGINES setting).
{"brandId":"71cd…5595","engines":["mock"],"questionCount":10,"lines":[{"kind":"answers","engine":"mock","model":"mock-1","units":10,"unitCostUsd":0,"costUsd":0},{"kind":"extraction","provider":"mock","model":"mock-judge-1","units":10,"unitCostUsd":0,"costUsd":0}],"totalUsd":0,"maxScanCostUsd":15,"withinCap":true,"enginesNotRunning":[{"id":"openai","reason":"not enabled on this server (ENGINES setting)"},…],"isMock":true,"basis":"…"}
```

- There is one `answers` line per engine and one `extraction` line. With the real engines and the committed
  prices, 50 questions on all three come to about **$12.44** (OpenAI $8.80, Gemini $3.08, Perplexity $0.50,
  extraction $0.06).
- `maxScanCostUsd` is the server's per-scan cost limit, set by the operator ($15 by default). `withinCap: false`
  means `run_scan` will refuse.
- `enginesNotRunning` lists **every** engine that won't run in this scan and why: unavailable on this server (for
  example no API key set) or available but not requested. It is filled in whether or not you named `engines`.

To make a scan cheaper, pass `engines` (for example `["perplexity"]`) or `questionIds` (a subset of active
questions). Both work the same way on `run_scan`.

### 5. Run the scan

`run_scan` takes the same input and returns **at once** with a `scanId`. The scan runs in the background.

```text
// run_scan { "brandId": "71cd35f6-012e-4d99-bc72-022f5db95595" }
MOCK DATA: Scan #1 queued (140bb477-fb10-414b-9c84-79d20f935d2d), estimated $0.00. Poll get_scan_status.
{"scanId":"140bb477-fb10-414b-9c84-79d20f935d2d","seq":1,"status":"queued","isMock":true,"estimate":{…}}
```

If the estimate is above the server's per-scan cost limit, nothing is queued and nothing is spent:

```
Error (cost_cap_exceeded): Estimated cost $16.00 is above the server's per-scan cost limit of $15.00, set by the operator. Ask fewer questions (questionIds) or engines (engines), or ask the operator to raise the limit.
{"error":{"code":"cost_cap_exceeded","message":"…","details":{"estimate":{…,"lines":[{"kind":"answers","engine":"mock","model":"mock-1","units":8,"unitCostUsd":2,"costUsd":16},…],"totalUsd":16,"maxScanCostUsd":15,"withinCap":false,…}}}}
```

The estimate in `details` shows which engine line to cut. Don't retry the same call: narrow `engines` or
`questionIds`, or ask a person to raise the limit.

### 6. Poll the status

Call `get_scan_status` until `status` is `completed`, `partial` or `failed`.

- **Mock engine:** a scan finishes within seconds. Poll every 2–5 seconds.
- **Real engines:** each answer is a web-search call that usually takes 10–60 seconds, and each engine runs a few
  calls at a time (4 by default). A 50-question scan on three engines takes roughly 5–15 minutes. Poll every
  30–60 seconds and watch `progress.answered`. (These times are estimates; they haven't been measured live yet.)

```text
// get_scan_status { "scanId": "140bb477-fb10-414b-9c84-79d20f935d2d" }
MOCK DATA: Scan #1 completed: 10/10 done, cost $0.00.
{"scanId":"140bb477-fb10-414b-9c84-79d20f935d2d","brandId":"71cd…5595","seq":1,"status":"completed","stopReason":null,"engines":["mock"],"isMock":true,"questionCount":10,"progress":{"expectedAnswers":10,"answered":10,"failed":0,"skipped":0},"estimatedCostUsd":0,"actualCostUsd":0,"error":null,"triggeredBy":"mcp","createdAt":"…","startedAt":"…","finishedAt":"…"}
```

| `status`    | Meaning                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `queued`    | Waiting for the worker.                                                                                   |
| `running`   | Asking questions. `progress` counts up.                                                                   |
| `completed` | Every answer succeeded.                                                                                   |
| `partial`   | Some answers failed (`progress.failed`) or were skipped at the cost limit. Metrics still work.            |
| `failed`    | No answer succeeded. `error` says why. Check `list_engines` and ask the operator to check the server log. |

`stopReason: "cost_cap"` means real spend reached the per-scan cost limit during the run (the estimate was too
low). The calls that were not made are counted in `progress.skipped`, not as failures.

### 7. Read the results

`get_metrics` with only a `brandId` returns the latest finished scan, with the change against the previous one.

```text
// get_metrics { "brandId": "71cd35f6-012e-4d99-bc72-022f5db95595" }
MOCK DATA: Scan #2: mentioned in 80% of 10 answers (+20 pts vs scan #1), avg position 1.75, own site cited in 70%, share of voice 32%.
{"brandId":"71cd…5595","isMock":true,"scans":[{"scanId":"748b…f89c","seq":2,"status":"completed","engines":["mock"],"isMock":true,…,"metrics":{"answers":{"total":10,"analysed":10,"errored":0,"skipped":0,"notExtracted":0,"notSearched":0},"mentionRate":0.8,"averagePosition":1.75,"citationRate":0.7,"shareOfVoice":{"sumOfAnswerCounts":25,"brand":{"answers":8,"share":0.32},"competitors":[{"competitorId":"8cc2…e387","name":"Competitor One","answers":6,"share":0.24},…]},"topCitedDomains":[{"domain":"vividads.com.au","answers":7,"owner":"brand","competitorId":null},{"domain":"business-reviews.example","answers":6,"owner":null,"competitorId":null},…],"sentiment":{"positive":5,"neutral":3,"negative":0,"not_mentioned":2,"not_scored":0},"byEngine":[{"engine":"mock","analysed":10,"mentionRate":0.8,"averagePosition":1.75,"citationRate":0.7}]},"change":{"previousScanId":"140b…5d2d","previousSeq":1,"comparable":{"sameQuestions":true,"sameEngines":true},"delta":{"mentionRate":0.2,"averagePosition":0.42,"citationRate":0.1,"shareOfVoice":0.0591}}}]}
```

Two definitions agents most often get wrong (all of them are in [metrics.md](metrics.md)):

- **Average position** is the brand's rank among the **tracked brands** (the brand and its competitors) mentioned
  in that answer, 1 = named first, averaged over the answers that mention the brand. Other businesses named in the
  answer are ignored. Lower is better, so a positive `delta.averagePosition` is a drop.
- **Share of voice counts answers, not raw mentions.** Each tracked brand counts at most once per answer, however
  often it is named. `sumOfAnswerCounts` is the sum of those answer counts (brand + every competitor), and each
  `share` is `answers / sumOfAnswerCounts`. Above, 8 + 6 + 6 + 5 = 25 and the brand's share is 8 / 25 = 32%.

Useful arguments: `scanId` (one specific scan, even a running one), `engines` and `category` (filters),
`from` / `to` and `limit` (1–100 finished scans, newest first, for a trend). **Check `change.comparable`** before
reporting a change: if `sameQuestions` or `sameEngines` is false, the two scans asked different things.

`get_cited_sources` lists which websites the engines cited, with their URLs. Use it to find the third-party sites
(review sites, directories, articles) worth getting the brand onto.

```text
// get_cited_sources { "brandId": "71cd…5595", "limit": 3, "urlsPerDomain": 2 }
MOCK DATA: Scan #2: 7 domains cited across 10 answers. Top: vividads.com.au (7, brand), business-reviews.example (6), competitor-one.example (6, competitor). Own site cited in 7 answers.
{"brandId":"71cd…5595","isMock":true,"scan":{…},"analysedAnswers":10,"unknownDomainCitations":0,"totalDomains":7,"domains":[{"domain":"vividads.com.au","owner":"brand","competitorId":null,"answers":7,"urlCount":1,"urls":[{"url":"https://www.vividads.com.au/","title":"Vivid Ads","answers":7,"engines":["mock"]}]},…]}
```

Pass `domain` to list every URL for one site. `limit` is 1–100 domains, `urlsPerDomain` 1–50.

## Errors

| Code                   | HTTP | What to do                                                                                 |
| ---------------------- | ---- | ------------------------------------------------------------------------------------------ |
| `validation_error`     | 400  | Fix the argument named in `message` / `details` and call again.                            |
| `unauthorized`         | 401  | The API key is missing or wrong (HTTP only).                                               |
| `not_found`            | 404  | The id doesn't exist. Use `list_brands` / `list_questions` to find the right one.          |
| `conflict`             | 409  | The name already exists. `details.brandId` gives the existing brand.                       |
| `cost_cap_exceeded`    | 422  | Narrow `engines` or `questionIds` using `details.estimate`, or ask a person.               |
| `no_engines_available` | 422  | No requested engine is usable. `details` names each one and why; `list_engines` shows all. |
| `internal_error`       | 500  | A bug or an outage. Report it; the server log has the detail.                              |

Example, asking for a question that doesn't belong to the brand:

```
Error (validation_error): Some questions are unknown, inactive or belong to another brand
{"error":{"code":"validation_error","message":"Some questions are unknown, inactive or belong to another brand","details":{"questionIds":["00000000-0000-4000-8000-000000000000"]}}}
```

## Good habits for agents

- **Never present mock data as real.** If a summary starts with `MOCK DATA:`, say so to the person.
- **Estimate before every scan**, and tell the person the total before running a real one.
- **Don't scan in a loop.** One scan per brand per reporting period (for example weekly) is the intended rhythm.
  Answers vary between runs, so small changes from one scan to the next are often noise; see
  [metrics.md](metrics.md).
- **Keep the question set and category names stable.** Adding or retiring questions changes what's measured;
  `change.comparable` will say so.
- **Report the denominator.** "Mentioned in 80% of 10 answers" is honest; "80%" alone hides how few answers
  there were.
- **`readOnly` tools are free.** Every tool except `create_brand`, `add_competitors`, `add_questions`,
  `deactivate_question` and `run_scan` only reads. Only `run_scan` spends money.
