# Metrics

What each metric means, how it is computed and where it falls short. The code is in
[`src/metrics/compute.ts`](../src/metrics/compute.ts) (maths) and
[`src/services/metrics.ts`](../src/services/metrics.ts) (choosing scans and filters).

## Read this first: AI answers are not stable

- **Answers vary between runs.** The same question to the same engine on the same day can name different
  businesses, in a different order, with different sources. A single scan is a sample, not a fact. Look at trends
  over several scans, and treat small changes (a few percentage points on a few dozen answers) as noise.
- **The API is not the consumer app.** The engine calls each provider's developer API with web search turned on.
  ChatGPT, Gemini and Perplexity as people use them add their own instructions, personalisation, location and
  history. Results are close to what a buyer sees, but not identical.
- **Gemini results are not localised.** The Gemini API documents no country or region setting for Google Search
  grounding, so Gemini answers aren't tailored to the brand's country, while OpenAI and Perplexity get the brand's
  country as the search location. **Put the location in the question wording**: "best banner printing in
  Melbourne", not "best banner printing". That keeps the three engines comparable.
- **An engine may answer without searching.** With `OPENAI_SEARCH_MODE=auto` (the default), ChatGPT decides for
  itself whether to search. Every answer records `searched`, and the metrics report `answers.notSearched`. An answer
  given without a search has no sources, so many of them pull the citation rate down.

## Which answers count

Every rate uses **analysed answers** as its denominator: answers that succeeded and have been extracted.

- **Failed calls** (timeouts, provider errors) are excluded and counted in `answers.errored`, so an outage never
  looks like a drop in visibility. A scan with failures ends as `partial`.
- **Calls skipped at the cost cap** are excluded and counted in `answers.skipped`. If a scan's actual spend reaches
  `MAX_SCAN_COST_USD` part-way through (the estimate was too low), the remaining calls are not made. They are not
  errors: the scan ends `partial` with `stopReason: "cost_cap"`, and its status shows them in `progress.skipped`.
- **Answers not extracted yet** are excluded and counted in `answers.notExtracted`.
- When nothing could be analysed, rates are `null`, not 0.

Each answer is read through its **newest extraction**. Re-running extraction with an improved extractor updates the
metrics without new AI calls, and the old rows stay for comparison.

## The metrics

| Metric                | Definition                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Mention rate**      | Share of analysed answers that mention the brand by name, alias or domain (0–1).                                                                                   |
| **Average position**  | Mean of the brand's position in answers that mention it. Position is the brand's **rank among tracked businesses** (the brand plus its competitors); 1 = first.    |
| **Share of voice**    | Brand-mentioning answers ÷ (brand-mentioning answers + each competitor's mentioning answers), with the same split for every competitor. Counts answers, not words. |
| **Citation rate**     | Share of analysed answers that cite one of the brand's own domains as a source.                                                                                    |
| **Top cited domains** | Domains the answers cite, with the number of answers citing each (once per answer), labelled `brand`, `competitor` or neither.                                     |
| **Sentiment**         | Count of analysed answers by tone toward the brand: `positive`, `neutral`, `negative`, `not_mentioned`, and `not_scored`.                                          |
| **By engine**         | Mention rate, average position and citation rate per engine.                                                                                                       |
| **Change**            | Each metric minus its value in the previous finished scan.                                                                                                         |

### Mentioned and cited (deterministic)

"Mentioned" and "cited" come from exact matching, never from an AI:

- Names, aliases and domains are matched case-insensitively at word boundaries. "Vivid" matches "Vivid's" but not
  "Vividly". An alias can be marked `caseSensitive`, and then only that exact capitalisation counts.
- When two tracked names overlap, the longer one wins. With a brand alias "Vivid" and a competitor "Vivid Signs",
  the text "Vivid Signs" counts for the competitor only.
- Cited URLs are reduced to their registrable domain (`https://www.vividads.com.au/x` → `vividads.com.au`, using
  the Public Suffix List). For Gemini, whose source links are Google redirects, the source domain comes from the
  link title. When that title isn't a domain, the source is left unknown and isn't counted, rather than guessed.

> **Warning: avoid generic single-word aliases.** A case-insensitive alias that is also an everyday word is counted
> every time the word appears. An alias "Vivid" would count "vivid colours" as a brand mention and inflate the mention
> rate and share of voice. Use the full name ("Vivid Ads") and the domain (`vividads.com.au`), which are already
> matched, plus specific multi-word aliases only. If a short alias is really needed, mark it case-sensitive:
> `{ "value": "Vivid", "caseSensitive": true }` matches "Vivid" but not "vivid colours". It still matches a
> sentence that starts with "Vivid …", so it is a mitigation, not a cure. See [`examples/vivid-ads.json`](../examples/vivid-ads.json).

### Position

Position is the rank **among tracked businesses only**: untracked businesses in the answer are ignored. If an answer
names an untracked business, then a competitor, then the brand, the brand's position is 2.

- With an LLM extractor (`EXTRACTOR_PROVIDER=openai|gemini`), a small model orders the tracked businesses that
  detection found by how strongly the answer recommends them.
- Without one, they're ordered by first appearance in the text.

The definition is the same in both modes. `extractions.extractor_version` records which mode produced each row.

**Limit:** position depends on which competitors are tracked. Adding a competitor can change positions from then on,
so compare positions only across scans with the same competitor list.

### Sentiment

The tone toward the brand comes from the LLM extractor. Without one (or when its call fails), a mentioned brand is
**not scored** (`not_scored`), and is never guessed as neutral. `not_mentioned` is set whenever detection doesn't find
the brand, even if the model disagrees. Such disagreements are logged.

**Limit:** tone is a model's judgement of one answer. Treat it as a rough signal.

### Change vs the previous scan

Compared with the brand's previous **finished** scan (`completed` or `partial`), with the same engine and category
filters applied to both. `change.comparable` says whether the two scans asked the same questions on the same engines.
When they didn't, the change mixes a real shift with a different sample.

## Filters

- **One scan:** `scanId`.
- **Latest finished scans:** a `limit` (default 1), optionally within `from`/`to` (scan creation time).
- **Narrow the answers:** `engines` and `category`, in either mode.
