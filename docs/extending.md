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
