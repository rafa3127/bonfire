---
status: accepted
date: 2026-08-04
refines: 0006-decoupled-persistence-archive-port, 0009-gce-state-export-via-ephemeral-reader, 0019-multi-game-front-door
---

# ADR 0021 — Canonical archive layout: GceCompute un-nests a wrapper directory on import

## Context

ADR 0006 promises the archive is a **portable, backend-agnostic tarball**: a `StateBlob` produced by
any `ComputePort` must restore correctly on any other. ADR 0019's second-game onboarding leans on
exactly that — the pre-seeded Astroneer world is created **locally** (`astroneer-local` hibernate →
`DockerCompute.exportState` → `LocalArchive`), uploaded to the save bucket, and woken in the cloud
(`GcsArchive.load` → `GceCompute.importState`). The first cross-adapter transfer the project ever runs.

It broke. The two adapters disagree on the tar's internal layout:

- **`DockerCompute`** uses Docker's `getArchive`/`putArchive`, whose archive **wraps the whole tree in a
  single top-level directory** named after the container's mount (`astroneer/Astro/…`). Its own import
  extracts at the mount's parent, so the wrapper maps back onto the mount — Docker→Docker round-trips.
- **`GceCompute`** streams `tar cf - -C <mount> .`, placing **contents at the tar root** (`Astro/…`), and
  imports with `tar xf - -C <mount>`, contents onto the disk root — GCE→GCE round-trips.

Cross the streams (Docker-made archive, GCE import) and the wrapper lands verbatim on the disk:
`/<mount>/astroneer/Astro/…`. The container then mounts the disk at `/astroneer` and finds the install
one level too deep (`/astroneer/astroneer/Astro/…`), sees an empty install, and SteamCMD crash-loops
trying to reinstall it. Found live in the Milestone 6 cloud run: a complete 2.6 GB Astroneer install on
disk, 64 container restarts, nothing ever listening on the game port. The `computeContract` never caught
it because each adapter's contract runs the round-trip **against itself only** — the mismatch is
strictly cross-adapter.

## Decision

**Define the canonical archive layout as "the tree's contents at the tar root, no wrapper directory"**
(GceCompute's existing form), and make **`GceCompute.importState` tolerant of a Docker-origin wrapper by
un-nesting it after extraction.**

After the tar extracts onto the mounted disk, if the disk holds **exactly one entry besides ext4's
`lost+found`, and it is a directory**, that entry is flattened into the disk root. The heuristic is safe
because a game install always has **many** top-level entries (`Astro`, `Engine`, `steamapps`, the server
binaries…), so a *sole* top-level directory can only be a wrapper. A GCE-origin archive (contents at
root = many entries) is left untouched; a Docker-origin archive (one `astroneer/` wrapper) is flattened.
The disk layout is then identical regardless of which adapter produced the archive.

Placed in the pure, gated `reader-worker.ts` command builders (`buildImportCommand`/`buildExportCommand`),
so the generated shell is unit-tested and 100%-covered; its runtime is integration-only (billable GCE),
verified on the re-wake.

## Alternatives considered

- **`tar --strip-components=1` on import.** Rejected: it assumes every archive has exactly one leading
  path component. GCE-origin archives depend on the reader's `tar` emitting a `./` prefix, which is not
  guaranteed across tar implementations — a wrong assumption would silently corrupt GCE's own (verified,
  billable) round-trip. The "lone directory" heuristic makes no such assumption.
- **Re-pack the pre-seeded bucket archive by hand (no code).** Rejected as the durable fix: it unblocks
  this one onboarding but leaves the ADR 0006 portability promise broken for the next game, and a correct
  re-pack must run on Linux anyway (Windows tar drops Unix ownership/modes — ADR-0009-class corruption).
- **Canonicalize on the wrapper convention and make GceCompute match.** Rejected: Docker names the
  wrapper after the mount basename while GCE would name it after its reader mount, so the names still
  diverge — "no wrapper" is the only convention both can actually agree on.
- **Normalize on the export side of DockerCompute.** Rejected for now: Docker's archive API forces the
  wrapper, so stripping it means transforming the tar stream (a re-tar or a stream library) — more code,
  a new dependency, and it would not fix the *already-uploaded* pre-seeded archive. Un-nesting on import
  fixes the existing bucket object and every future onboarding in one place.

## Consequences

- `GceCompute.importState` flattens a lone wrapper directory; a Docker-origin pre-seeded archive now
  restores with the install at the disk root, so the game container finds it and boots without a SteamCMD
  reinstall. The existing bucket archive is fixed by the next wake — no re-pack.
- The tar in/out shell moves into pure `buildImportCommand`/`buildExportCommand` helpers in
  `reader-worker.ts` (gated, unit-tested); `gce-compute.ts` composes them. Export is unchanged in
  behavior (contents at root) — only relocated for symmetry and coverage.
- Assumption recorded: the un-nest fires on a **sole top-level directory**. A hypothetical *world-only*
  archive (ADR 0008 D2's deferred toggle) with a single directory would be flattened too; revisit if that
  layout ever ships. Whole-install archives (today's only kind) always have many top-level entries.
- Verified end-to-end on the Milestone 6 re-wake (integration/billable, like all of `gce-compute.ts`).
