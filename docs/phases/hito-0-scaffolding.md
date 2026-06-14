# Milestone 0 — Scaffolding + docs

**Goal:** a repo that compiles empty (`tsc -b` and `vitest` green with no tests yet) and complete
documentation. No implementation code.

## Checklist

### Documentation
- [x] `CLAUDE.md`
- [x] `docs/00-vision.md`, `01-architecture.md`, `02-roadmap.md`, `03-domain-spec.md`
- [x] `docs/phases/hito-0`, `hito-1`, `docs/glossary.md`

### Monorepo skeleton
- [x] Root `package.json` (`"type": "module"`, `build`/`test`/`lint` scripts), `packageManager: pnpm@11.6.0`
- [x] `pnpm-workspace.yaml` → `packages/*`, `packages/adapters/*`, `apps/*`
- [x] `tsconfig.base.json` (strict, NodeNext, `composite`, flags from the stack decision)
- [x] Vitest projects config (unit by default, `integration` with tag) — `vitest.config.ts` with
      `test.projects` (instead of `vitest.workspace.ts`, deprecated in Vitest 3.2)
- [x] `.gitattributes` (`* text=auto eol=lf`; `*.sh`/`*.env`/`*.yml` → LF)
- [x] `.editorconfig`, `.gitignore`, ESLint (`no-restricted-imports` + `no-restricted-globals` that isolate `core`)
- [x] Empty packages with their `package.json` + `tsconfig.json` (with `references`):
      `core`, `adapters/{compute-docker,game-palworld,comms-console}`, `test-support`,
      `apps/palworld-local`
- [x] `infra/palworld/docker-compose.yml` (local reference for the container)

### Environment (prerequisites — user action)
- [ ] Install Docker Desktop (WSL2 backend), daemon running
- [ ] `%USERPROFILE%\.wslconfig`: `memory=16GB`, `networkingMode=mirrored`
- [x] WSL2 + Ubuntu installed and running (VERSION 2)
- [x] `corepack enable pnpm` (shims in `%LOCALAPPDATA%\Corepack\shims`, added to the user PATH)
- [x] `git init`

## Exit criterion (Definition of Done)

- `corepack enable pnpm && pnpm install` runs without error.
- `pnpm -r build` (`tsc -b`) green with the empty packages.
- `pnpm test` green (no tests yet, or with a trivial test per package).
