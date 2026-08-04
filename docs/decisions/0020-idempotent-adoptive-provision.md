---
status: accepted
date: 2026-08-04
refines: 0002-hexagonal-architecture, 0006-decoupled-persistence-archive-port
---

# ADR 0020 — `ComputePort.provision` is idempotent: it adopts an existing resource

## Context

The domain is total and stateless across process runs: from `DARK`, `reduce` on `Kindle` **always**
emits a `Provision` command (`reduce.ts`), and the executor interprets it by calling
`compute.provision(spec)` (ADR 0004). Real adapters name the resource deterministically after
`spec.name` (the Docker container name, the GCE instance name), so the handle is reconstructable
without persisted state — that is by design (`CommandHandler.currentHandle = { id: spec.name }`).

But `provision` was specified — and implemented — as **blind-create**: `DockerCompute.provision`
calls `createContainer`, `GceCompute.provision` calls `instances.insert`. When the named resource
already exists **stopped** — the normal state after an auto-`rest`, which powers the resource off but
does **not** destroy it — a fresh `kindle` re-emits `Provision` and the create fails: Docker returns
**HTTP 409** (name in use), GCE returns **ALREADY_EXISTS**. A CLI re-`kindle` after auto-rest crashes;
so would `/bonfire-admin kindle` over a stopped VM. The Discord `light` path dodges it only because it
branches on `getState` and calls `powerOn` directly (found live, Milestone 6 local run — defect 9 in
`docs/phases/hito-6-second-game.md`).

The gap is a contract ambiguity: "provision" conflated **create** with **ensure**. The domain only
ever means *ensure the resource exists so I can power it on*; it never means *create a second one*.

## Decision

**`provision` is idempotent with adopt semantics.** Provisioning a spec whose resource already exists
**adopts** it — returns a handle to the existing resource **without disturbing its state or its disk**
— instead of failing. Creation happens only when no resource with that name exists; after `destroy`
frees the name, a subsequent `provision` creates afresh.

- **Identity is the name.** `spec.name` is the resource's stable identity (already true of every
  adapter). Adoption keys on it.
- **Adopt never mutates.** Adopting a `Stopped` resource leaves it Stopped; adopting a `Running` one
  leaves it Running (a no-op). Only `powerOn`/`powerOff`/`destroy` change lifecycle. This keeps the
  world intact: adoption must never touch the data disk.
- **Contract-first (SDD).** The semantics land in the port doc + the shared `computeContract` + the
  fake **in their own commit**, red for the real adapters, before the adapter fixes make it green:
  the contract grows *"provision is idempotent: re-provisioning adopts the existing resource without
  disturbing it"* (provision → powerOn → provision again → same handle, still Running).
- **The domain and the executor do not change.** `reduce` stays pure and total; the executor still
  emits one `Provision`. Idempotency lives entirely in the port contract — exactly where "ensure the
  infra exists" belongs.

## Alternatives considered

- **Guard in the domain / executor (query `getState` before emitting `Provision`).** Rejected: it
  pushes infra reconciliation into the pure core, reads the clock/world mid-reduce, and every command
  path would have to repeat the branch the Discord `light` path already hand-rolls. "Ensure the
  resource exists" is an adapter responsibility, not a domain state.
- **Adopt in each composition root (like `CommandHandler.light` does).** Rejected: it is the same
  branch duplicated in every caller (CLI `kindle`, admin `kindle`, `light`), and each new game/app
  re-derives it — the exact bug surfaced in a *new* CLI (`astroneer-local`). One idempotent contract,
  honored by every adapter, is the DRY fix.
- **Make `powerOn` create-if-absent instead.** Rejected: it overloads `powerOn` with provisioning and
  blurs the executor's `Provision → PowerOn` sequence; `provision` is already the "ensure infra" verb.

## Consequences

- `ComputePort.provision`'s doc states the idempotent/adopt contract; `docs/01-architecture.md` mirrors
  it. Every `ComputePort` implementation (current and future) must honor it — a new obligation, but a
  small one (catch the already-exists error, look the resource up, return its handle).
- `computeContract` grows the idempotent-adopt test; it runs against `FakeCompute` (unit) and the real
  `DockerCompute` / `GceCompute` (integration). `FakeCompute` adopts by name and frees the name on
  `destroy`.
- `DockerCompute.provision` adopts on 409 (`getContainer(spec.name).inspect()` → its id);
  `GceCompute.provision` adopts on ALREADY_EXISTS and **skips** the self-stop IAM re-grant (instance
  IAM outlives nothing but the instance, so an existing instance already carries it). The GCE path is
  verified in the batched Milestone 6 cloud run, like all of `gce-compute.ts`.
- Closes defect 9 of the Milestone 6 local run; the CLI re-`kindle` after auto-rest and
  `/bonfire-admin kindle` over a stopped resource both become safe.
