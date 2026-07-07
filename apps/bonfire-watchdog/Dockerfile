# Watchdog service image (ADR 0013 D3). Built from the repo root as context
# (`docker build -f apps/bonfire-watchdog/Dockerfile -t <registry>/bonfire/watchdog:<tag> .`) because
# the service depends on workspace packages. Multi-stage: build the monorepo, then `pnpm deploy` a
# self-contained, prod-only tree for just the watchdog into the runtime image.
#
# Runtime: Cloud Run, invoked by Cloud Scheduler over OIDC (IAM enforces the caller; the app has no
# token logic). ADC resolves to the service's runtime SA via the metadata server — no baked credentials.

# syntax=docker/dockerfile:1
FROM node:24-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm -r build
# Self-contained deployment of just the watchdog, with workspace deps injected and devDeps pruned.
# --legacy: pnpm v10 requires injected workspaces for deploy; the legacy mode is the pre-v10 self-
# contained copy, which is exactly what this image wants (build-time only, no effect on local dev).
RUN pnpm --filter bonfire-watchdog --prod deploy --legacy /app

FROM node:24-slim AS runtime
# The hibernate path shells out to `gcloud compute ssh` (the ephemeral reader, ADR 0009), so the image
# must carry the Google Cloud CLI and an ssh client — Cloud Run provides no tooling of its own. gcloud
# picks up the runtime SA's credentials from the metadata server, like on GCE.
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
