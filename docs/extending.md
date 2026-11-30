# Extending the engine

> Work in progress: the full guide (adding an answer engine, an MCP tool, a metric, and each "later" feature) is
> written at build step 7. Sections below are filled in as the code they describe lands.

## Changing models and prices

Models are configuration, not code. Each engine's default model, its token prices, its search price and the
estimate assumptions live in [`config/pricing.json`](../config/pricing.json). `OPENAI_MODEL`, `GEMINI_MODEL` and
`PERPLEXITY_MODEL` override the default. An overriding model must be listed in the pricing file, or that engine is
switched off with a reason (so the cost cap never runs on an unknown price).

To switch model:

1. Check the provider's current docs: the model supports web search (grounding) and its price.
2. Add or update it under `engines.<engine>.models` in `config/pricing.json`, and update `asOf`.
3. Set `<ENGINE>_MODEL` in `.env`, then run `npm run smoke` with a real key.
4. Record the change in `DECISIONS.md`.

### Cheaper OpenAI option to test: `gpt-6.2-sol`

The default `gpt-6.2-astra` ($8 / $40 per 1M tokens) is the only model the OpenAI web search guide names (DECISIONS.md
D24, D34). `gpt-6.2-sol` ($2 / $10, already in the pricing file) costs about a quarter as much. As of 2026-11-30, the
docs don't confirm that it supports the `web_search` tool. Once that's confirmed:

1. Set `OPENAI_MODEL=gpt-6.2-sol` and run `npm run smoke`.
2. Check that the smoke answer has citations and `searched: true`.
3. Compare a small scan against `gpt-6.2-astra` before switching. Answers from different models aren't directly
   comparable over time, so note the switch date.

## Add an operation (REST route and MCP tool)

Every operation is defined once in `src/operations/<name>.ts`: name, an agent-facing description, one example, a zod
input, a zod output, a `run` that calls a service in `src/services/`, and a one-line `summarize`. The same
schemas validate REST and MCP input, serialise REST output and generate the OpenAPI spec.

1. Put the business logic in a service function (`src/services/`). Operations hold no logic.
2. Add schemas to `src/schemas/` if the input or output is new. Reuse `src/schemas/common.ts` for ids, engine lists,
   numbers and dates, so the same input works in a JSON body, a query string and an MCP call.
3. Copy a small operation such as `src/operations/get-scan-status.ts`, then add it to `OPERATIONS` in
   `src/operations/index.ts`. `mcp: true` exposes it as an MCP tool (`src/mcp/server.ts` registers it, with no other
   change). Set `readOnly` honestly: agents use it to decide what they may call freely.
4. Add one line to `V1_ROUTES` in `src/api/routes/v1.ts`. Path parameters (`:brandId`) must be fields of the input.
   The rest of the input comes from the query string for GET and the JSON body for POST.
5. Add a test in `test/e2e/`. `test/e2e/rest.test.ts` checks that every operation has a route in the OpenAPI document,
   and `test/e2e/mcp-http.test.ts` that every operation is an MCP tool.

Full guide in step 7.
