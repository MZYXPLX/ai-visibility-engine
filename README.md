# AI Visibility Engine

Measures how visible a brand is in AI answer engines (ChatGPT, Gemini, Perplexity): whether the brand is mentioned,
how high, which competitors appear instead, which sites are cited, and the tone toward the brand. Exposed through a
REST API and an MCP server for AI agents.

> **Status:** under construction. Steps 1–4 of 7 are done (schema; engine adapters; extraction and metrics; scan runner, job queue and cost cap). Full setup
> and agent docs arrive in step 7. The build spec is in [CLAUDE.md](CLAUDE.md), and design decisions are in
> [DECISIONS.md](DECISIONS.md).

## Quick start (no Docker)

```bash
npm install
cp .env.example .env        # set API_KEY (16+ chars); DATABASE_URL defaults to embedded PGlite
npm run dev                 # http://localhost:3000/health, OpenAPI at /docs
```

## Quick start (Docker)

```bash
cp .env.example .env        # set API_KEY
docker compose up --build
```

## Scripts

| Command               | What it does                                                |
| --------------------- | ----------------------------------------------------------- |
| `npm run dev`         | Run the server with reload (tsx)                            |
| `npm run build`       | Compile to `dist/`                                          |
| `npm start`           | Run the compiled server                                     |
| `npm run migrate`     | Apply committed migrations                                  |
| `npm run db:generate` | Generate a migration after changing `src/db/schema.ts`      |
| `npm run lint`        | ESLint (type-aware) + Prettier check                        |
| `npm run typecheck`   | `tsc --noEmit`                                              |
| `npm test`            | Vitest (PGlite in memory; `TEST_DATABASE_URL` for Postgres) |
