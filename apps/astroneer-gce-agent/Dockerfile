# In-VM idle-watch agent image (ADR 0011 D1), Astroneer flavor (ADR 0019 D3). Built from the repo root
# as context (`docker build -f apps/astroneer-gce-agent/Dockerfile -t <registry>/bonfire/astroneer-agent:<tag> .`)
# because the agent depends on workspace packages. Multi-stage: build the monorepo, then `pnpm deploy` a
# self-contained, prod-only tree for just the agent into the runtime image.
#
# Runtime: launched by the VM startup script with `--network host` (localhost TCP console + the metadata
# server) and a base64 `--env-file`. ADC resolves to the VM's service account via the metadata server,
# so no credentials are baked in.

# syntax=docker/dockerfile:1
FROM node:24-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm -r build
# Self-contained deployment of just the agent, with workspace deps injected and devDeps pruned.
# --legacy: pnpm v10 requires injected workspaces for deploy; the legacy mode is the pre-v10 self-
# contained copy, which is exactly what this image wants (build-time only, no effect on local dev).
RUN pnpm --filter astroneer-gce-agent --prod deploy --legacy /app

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
USER node
CMD ["node", "dist/main.js"]
