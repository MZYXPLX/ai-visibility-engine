# Adapter fixtures

Each fixture is a provider response body whose **field names, nesting and types follow the provider's official API
reference and examples**, read on 2026-11-30. The **values** (answer text, URLs, titles, token counts) are our own:
the docs' examples are partly truncated (`"https://..."`, `"....."`), and reproducing them verbatim is not
appropriate. All URLs use the reserved `.example` TLD.

| Fixture                                     | Documented shape it follows                                                                                                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openai/web-search-response.json`           | Responses API object with `web_search_call` + `message`/`output_text`/`url_citation` items, `usage`, `tool_usage.web_search.num_requests` ([guide][oa-guide], [reference][oa-ref])                    |
| `gemini/grounded-response.json`             | `generateContent` response with `groundingMetadata` (`webSearchQueries`, `searchEntryPoint`, `groundingChunks[].web`, `groundingSupports`) and `usageMetadata` ([guide][g-guide], [reference][g-ref]) |
| `perplexity/agent-web-search-response.json` | Agent API response with `search_results` + `message` output items and `usage` incl. `tool_calls_details` and `cost` ([quickstart][p-quick], [web search tool][p-ws])                                  |

**When live testing shows a different shape:** save the real response (with secrets removed) as a new fixture next to
these, add a test for it, and fix the adapter's `parse.ts`. The full provider response of every live call is also
stored in `answers.raw_response`.

[oa-guide]: https://developers.openai.com/api/docs/guides/tools-web-search
[oa-ref]: https://developers.openai.com/api/reference/resources/responses/methods/create
[g-guide]: https://ai.google.dev/gemini-api/docs/google-search
[g-ref]: https://ai.google.dev/api/generate-content
[p-quick]: https://docs.perplexity.ai/docs/agent-api/quickstart.md
[p-ws]: https://docs.perplexity.ai/docs/agent-api/tools/web-search.md
