# Using the engine from an AI agent

This is the recommended workflow for an agent (Claude Code, Claude Desktop, or your own) that talks to the engine
over MCP. The REST API offers the same 12 operations with the same inputs and outputs (see the
[table in the README](../README.md#rest-api)), so the workflow is identical there.

Every example response below is real output from the built server with the mock engine (`ENGINES=mock`,
`EXTRACTOR_PROVIDER=mock`) and the example brand from `npm run seed:example`. Long JSON is trimmed with `…`.

## How results look

Every tool result is one text block:

1. **A one-line summary.** Often that's all an agent needs.
2. **The full result as compact JSON** on the next line. It is byte-for-byte the same JSON the REST API returns.

Errors are tool errors (`isError: true`). The first line is `Error (<code>): <message>` and the second is
`{ "error": { "code", "message", "details" } }`. The codes are listed in [Errors](#errors).

Conventions:

- Rates are between 0 and 1 (`0.8` = 80%). Positions start at 1 (1 = the first tracked business named).
- Timestamps are ISO 8601 (UTC). Ids are UUIDs.
- Inputs accept shorthands: an alias or question can be a plain string, and `engines` can be an array or
  `"openai,gemini"`.
- Unknown argument names are rejected, so a typo is an error rather than silently ignored.

## The workflow

```
list_brands ─┬─ brand exists ──────────────────────────────┐
             └─ create_brand (with competitors) ─┐         │
                                                 ▼         ▼
                                         add_questions → estimate_scan_cost → run_scan
                                                                                 │
                                         get_scan_status (every few seconds) ◄───┘
                                                 │ completed | partial | failed
                                                 ▼
                                   get_metrics, get_cited_sources
```

### 1. Find or create the brand

Always start with `list_brands`: brand names are unique, so creating one that exists fails with `conflict`
(and the error's `details.brandId` gives you the existing id).

```text
// list_brands {}
1 brand: Vivid Ads
{"brands":[{"id":"99bf2bc5-90a9-4bba-b936-64b8f9d09859","name":"Vivid Ads","aliases":[],"domains":["vividads.com.au"],"country":"AU","language":"en","createdAt":"2026-11-30T22:36:38.061Z","competitorCount":3,"activeQuestionCount":10,"latestScan":null}]}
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
- **`country`** (default `AU`) is sent as the search location to the engines that support one (OpenAI and
  Perplexity; Gemini has no documented setting).

Use `get_brand` to see a brand's competitors, and `add_competitors` to add more later.

### 2. Add buyer questions

Write questions the way a buyer would ask an AI assistant, and **put the location in the wording** ("in
Melbourne"), because Gemini answers are not localised to the brand's country.

```json
// add_questions
{
  "brandId": "99bf2bc5-90a9-4bba-b936-64b8f9d09859",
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
- `category` (default `general`) is what `get_metrics` filters by. Use a small, stable set.

`list_questions` shows the active questions (`active: "all"` or `false` for retired ones).

### 3. Estimate the cost

Real engines cost real money. Always estimate first; it makes no AI calls.

```text
// estimate_scan_cost { "brandId": "99bf2bc5-90a9-4bba-b936-64b8f9d09859" }
10 questions × 1 engine ≈ $0.00 (cap $15.00): within the cap.
{"brandId":"99bf…9859","engines":["mock"],"questionCount":10,"lines":[{"kind":"answers","engine":"mock","model":"mock-1","units":10,"unitCostUsd":0,"costUsd":0},{"kind":"extraction","provider":"mock","model":"mock-judge-1","units":10,"unitCostUsd":0,"costUsd":0}],"totalUsd":0,"maxScanCostUsd":15,"withinCap":true,"unavailableEngines":[],"basis":"Per-question token and search assumptions and prices from the pricing file (as of 2026-11-30); actual cost depends on answer length and searches."}
```

There is one `answers` line per engine and one `extraction` line. With the real engines and the committed prices,
50 questions on all three come to about **$12.44** (OpenAI $8.80, Gemini $3.08, Perplexity $0.50, extraction
$0.06), under the default $15 cap. `unavailableEngines` lists configured engines that can't be used and why
(for example `OPENAI_API_KEY is not set`).

To make a scan cheaper, pass `engines` (for example `["perplexity"]`) or `questionIds` (a subset of active
questions). Both work the same way on `run_scan`.

### 4. Run the scan

`run_scan` takes the same input and returns **at once** with a `scanId`. The scan runs in the background.

```text
// run_scan { "brandId": "99bf2bc5-90a9-4bba-b936-64b8f9d09859" }
Scan #1 queued (1ddaeedd-958d-4895-91c2-3b8cb80f55e3), estimated $0.00. Poll get_scan_status.
{"scanId":"1ddaeedd-958d-4895-91c2-3b8cb80f55e3","seq":1,"status":"queued","estimate":{…}}
```

If the estimate is above `MAX_SCAN_COST_USD`, nothing is queued and nothing is spent:

```
Error (cost_cap_exceeded): Estimated cost $16.00 is above MAX_SCAN_COST_USD ($15.00). Ask fewer questions or engines, or raise the cap.
{"error":{"code":"cost_cap_exceeded","message":"…","details":{"estimate":{…,"lines":[{"kind":"answers","engine":"mock","model":"mock-1","units":8,"unitCostUsd":2,"costUsd":16},…],"totalUsd":16,"maxScanCostUsd":15,"withinCap":false,…}}}}
```

The estimate in `details` shows which engine line to cut. Don't retry the same call: narrow `engines` or
`questionIds`, or ask a person to raise the cap.

### 5. Poll the status

Call `get_scan_status` every few seconds (a real 50-question scan takes minutes, the mock takes a second) until
`status` is `completed`, `partial` or `failed`.

```text
// get_scan_status { "scanId": "1ddaeedd-958d-4895-91c2-3b8cb80f55e3" }
Scan #1 completed: 10/10 done, cost $0.00.
{"scanId":"1ddaeedd-958d-4895-91c2-3b8cb80f55e3","brandId":"99bf…9859","seq":1,"status":"completed","stopReason":null,"engines":["mock"],"questionCount":10,"progress":{"expectedAnswers":10,"answered":10,"failed":0,"skipped":0},"estimatedCostUsd":0,"actualCostUsd":0,"error":null,"triggeredBy":"mcp","createdAt":"2026-11-30T22:37:03.706Z","startedAt":"2026-11-30T22:37:04.485Z","finishedAt":"2026-11-30T22:37:04.568Z"}
```

| `status`    | Meaning                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------- |
| `queued`    | Waiting for the worker.                                                                      |
| `running`   | Asking questions. `progress` counts up.                                                      |
| `completed` | Every answer succeeded.                                                                      |
| `partial`   | Some answers failed (`progress.failed`) or were skipped at the cost cap. Metrics still work. |
| `failed`    | No answer succeeded. `error` says why. Check the engine's API key and the server log.        |

`stopReason: "cost_cap"` means real spend reached the cap during the run (the estimate was too low). The calls
that were not made are counted in `progress.skipped`, not as failures.

### 6. Read the results

`get_metrics` with only a `brandId` returns the latest finished scan, with the change against the previous one.

```text
// get_metrics { "brandId": "99bf2bc5-90a9-4bba-b936-64b8f9d09859" }
Scan #2: mentioned in 80% of 10 answers (+20 pts vs scan #1), avg position 1.75, own site cited in 70%, share of voice 32%.
{"brandId":"99bf…9859","scans":[{"scanId":"3d86…cef2b","seq":2,"status":"completed","engines":["mock"],…,"metrics":{"answers":{"total":10,"analysed":10,"errored":0,"skipped":0,"notExtracted":0,"notSearched":0},"mentionRate":0.8,"averagePosition":1.75,"citationRate":0.7,"shareOfVoice":{"totalMentions":25,"brand":{"answers":8,"share":0.32},"competitors":[{"competitorId":"f064…aa9","name":"Competitor One","answers":6,"share":0.24},…]},"topCitedDomains":[{"domain":"vividads.com.au","answers":7,"owner":"brand","competitorId":null},{"domain":"business-reviews.example","answers":6,"owner":null,"competitorId":null},…],"sentiment":{"positive":5,"neutral":3,"negative":0,"not_mentioned":2,"not_scored":0},"byEngine":[{"engine":"mock","analysed":10,"mentionRate":0.8,"averagePosition":1.75,"citationRate":0.7}]},"change":{"previousScanId":"1dda…55e3","previousSeq":1,"comparable":{"sameQuestions":true,"sameEngines":true},"delta":{"mentionRate":0.2,"averagePosition":0.42,"citationRate":0.1,"shareOfVoice":0.0591}}}]}
```

Useful arguments: `scanId` (one specific scan, even a running one), `engines` and `category` (filters),
`from` / `to` and `limit` (several finished scans, newest first, for a trend). What each number means, and its
limits, is in [metrics.md](metrics.md). Two points matter most for agents:

- **Check `change.comparable`** before reporting a change. If `sameQuestions` or `sameEngines` is false, the two
  scans asked different things, and the delta is not a like-for-like trend.
- **A lower `averagePosition` is better** (1 = named first). A positive `delta.averagePosition` is a drop.

`get_cited_sources` lists which websites the engines cited, with their URLs. Use it to find the third-party sites
(review sites, directories, articles) worth getting the brand onto.

```text
// get_cited_sources { "brandId": "99bf…9859", "limit": 3, "urlsPerDomain": 2 }
Scan #2: 7 domains cited across 10 answers. Top: vividads.com.au (7, brand), business-reviews.example (6), competitor-one.example (6, competitor). Own site cited in 7 answers.
{"brandId":"99bf…9859","scan":{…},"analysedAnswers":10,"unknownDomainCitations":0,"totalDomains":7,"domains":[{"domain":"vividads.com.au","owner":"brand","competitorId":null,"answers":7,"urlCount":1,"urls":[{"url":"https://www.vividads.com.au/","title":"Vivid Ads","answers":7,"engines":["mock"]}]},…]}
```

Pass `domain` to list every URL for one site.

## Errors

| Code                   | HTTP | What to do                                                                               |
| ---------------------- | ---- | ---------------------------------------------------------------------------------------- |
| `validation_error`     | 400  | Fix the argument named in `message` / `details` and call again.                          |
| `unauthorized`         | 401  | The API key is missing or wrong (HTTP only).                                             |
| `not_found`            | 404  | The id doesn't exist. Use `list_brands` / `list_questions` to find the right one.        |
| `conflict`             | 409  | The name already exists. `details.brandId` gives the existing brand.                     |
| `cost_cap_exceeded`    | 422  | Narrow `engines` or `questionIds` using `details.estimate`, or ask a person.             |
| `no_engines_available` | 422  | No requested engine is usable. `details` names each one and why (usually a missing key). |
| `internal_error`       | 500  | A bug or an outage. Report it; the server log has the detail.                            |

Example, asking for a question that doesn't belong to the brand:

```
Error (validation_error): Some questions are unknown, inactive or belong to another brand
{"error":{"code":"validation_error","message":"Some questions are unknown, inactive or belong to another brand","details":{"questionIds":["00000000-0000-4000-8000-000000000000"]}}}
```

## Good habits for agents

- **Estimate before every scan**, and tell the person the total before running a real one.
- **Don't scan in a loop.** One scan per brand per reporting period (for example weekly) is the intended rhythm.
  Answers vary between runs, so small changes from one scan to the next are often noise; see
  [metrics.md](metrics.md).
- **Keep the question set stable.** Adding or retiring questions changes what's measured; `change.comparable`
  will say so.
- **Report the denominator.** "Mentioned in 80% of 10 answers" is honest; "80%" alone hides how few answers
  there were.
- **`readOnly` tools are free.** Every tool except `create_brand`, `add_competitors`, `add_questions`,
  `deactivate_question` and `run_scan` only reads. Only `run_scan` spends money.
