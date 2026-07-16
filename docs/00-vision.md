# 00 — Vision

## The problem

Hosting a dedicated video-game server for a group of friends has two bad options:
a **fixed 24/7 VPS** (you pay even when no one is playing, and it "stays on" out of forgetfulness), or
**setting it up by hand every time** (friction that kills the urge to play).

## The solution

**Bonfire**: a platform where anyone in the group **turns the server on on demand**
(`kindle`) from a channel they already use, and the server **shuts itself off** (`rest`) when it detects that
no one has been playing for X amount of time. You pay only for what you use, with no manual supervision.

## Product requirements

1. **Containerized server** for a dedicated game (test case: Palworld).
2. **Consumption-based deployment**, on/off-able, in the cloud (target: GCP or another by cost).
3. **Communication layer** so any participant can turn it on/off.
4. **Activity watchdog**: every X amount of time it checks for players; if there are none, **shuts off automatically**.
5. **Generic**: hexagonal architecture that allows replicating the structure
   *server / deployment / communication* for any game, infra, or channel.

## Design principles

- **Interchangeability first.** Game, infra, and channel are ports with adapters. Changing one does not
  touch the domain.
- **Local before cloud.** The first deliverable runs 100% on the dev's machine (Docker +
  CLI), validating the architecture and auto-shutdown without spending a cent.
- **Functional core, imperative shell.** Pure, testable domain; I/O and time live at the
  boundary.
- **Real savings through automation.** The value is not just the price/hour, it is that it **never
  stays on**.

## Non-goals (for now)

- We do not write the game server binary (the studio provides it; we orchestrate it).
- We are not pursuing a multi-tenant SaaS in v0; first a group of friends.
- We do not optimize for intensive 24/7 use (a fixed VPS wins there); Bonfire shines with bursty use.

## Test case: Palworld

Native Linux server via SteamCMD (appid 2394010), UDP 8211, RCON 25575, REST 8212. Heavy
(8-16 GB RAM). Community image `thijsvanloef/palworld-server-docker`. See
`docs/01-architecture.md` for how the adapter encapsulates these details.

## Second game: Astroneer (Milestone 6 — the abstraction's proof)

Windows-only server run under Wine (community image), controlled through a proprietary
single-client TCP console instead of REST — deliberately different plumbing, same three-verb
`GameServerPort`. Integrated as one new adapter + one sibling app, with `core` and every other
adapter untouched (ADR 0017).
