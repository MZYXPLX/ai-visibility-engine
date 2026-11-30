# syntax=docker/dockerfile:1
# Two stages: build TypeScript, then run the compiled JS with production dependencies only.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Committed SQL migrations, applied on start when MIGRATE_ON_START=true (the default).
COPY drizzle ./drizzle
# Prices, default models and estimate assumptions (see config/pricing.json).
COPY config ./config
# Example brand setup, loaded with: docker compose exec app node dist/cli/seed-example.js
COPY examples ./examples
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/health" || exit 1
CMD ["node", "dist/main.js"]
