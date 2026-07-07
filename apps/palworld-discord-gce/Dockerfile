# Discord front-door service image (ADR 0014). Built from the repo root as context
# (`docker build -f apps/palworld-discord-gce/Dockerfile -t <registry>/bonfire/discord:<tag> .`)
# because the service depends on workspace packages. Multi-stage: build the monorepo, then
# `pnpm deploy` a self-contained, prod-only tree into the runtime image.
#
# Runtime: Cloud Run, invoked by Discord (public at the IAM layer; every request Ed25519-verified
# in-app). ADC resolves to the service's runtime SA via the metadata server — no baked credentials.

# syntax=docker/dockerfile:1
FROM node:24-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm -r build
# Self-contained deployment of just this service, with workspace deps injected and devDeps pruned.
# --legacy: pnpm v10 requires injected workspaces for deploy; the legacy mode is the pre-v10 self-
# contained copy, which is exactly what this image wants (build-time only, no effect on local dev).
RUN pnpm --filter palworld-discord-gce --prod deploy --legacy /app

FROM node:24-slim AS runtime
# The wake path shells out to `gcloud compute ssh` (the ephemeral reader, ADR 0009) and cold
# hibernate exports the same way, so the image must carry the Google Cloud CLI + an ssh client —
# same requirement (and same risk to validate live) as the watchdog image.
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl gnupg ca-certificates openssh-client \
  && curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg \
    | gpg --dearmor -o /usr/share/keyrings/cloud.google.gpg \
  && echo "deb [signed-by=/usr/share/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" \
    > /etc/apt/sources.list.d/google-cloud-sdk.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends google-cloud-cli \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
# Run unprivileged; gcloud needs a writable HOME for its config + the generated SSH key pair.
USER node
ENV HOME=/home/node
CMD ["node", "dist/main.js"]
