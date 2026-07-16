---
status: accepted
date: 2026-07-09
refines: 0002-hexagonal-architecture
---

# ADR 0017 — The second game is Astroneer (Milestone 6)

## Context

Milestone 6 is the proof the whole architecture exists for: a **second game** integrated by writing
only a new `GameServerPort` adapter — `core`, the compute/archive/comms adapters, the apps' shape
and the cloud platform must not change. The roadmap left the game "to be defined"; the group picked
**Astroneer** (their game, decided out-of-band — recorded here).

Astroneer is a genuinely different specimen from Palworld, which is what makes it a good proof:

- **The control plane is a proprietary TCP console, not REST.** The dedicated server exposes a
  plain TCP socket (`ConsolePort` in `AstroServerSettings.ini`, optional `ConsolePassword`), *not*
  HTTP with Basic auth. Protocol: the password (when set) is sent as the first `\n`-terminated
  line; each command is a `\n`-terminated text line (`DSListPlayers`, `DSServerStatistics`,
  `DSSaveGame`, `DSServerShutdown`, …); responses are JSON, `\r\n`-separated.
- **The console accepts ONE client at a time.** A connection held open starves every other caller.
- **There is no in-game broadcast.** `saveAndShutdown`'s `message` cannot reach players.
- **The server binary is Windows-only**, run on Linux under Wine inside community docker images —
  an ops wrinkle the *compute* layer should absorb without noticing (it runs whatever image the
  spec names).

## Decision

### D1 — `@bonfire/game-astroneer`, mirroring the Palworld adapter's shape

A new adapter package implementing `GameServerPort` (`status`, `getActivePlayers`,
`saveAndShutdown`) with the established split: **pure parsing** (zod at the boundary) and an
**injectable transport**, so the logic is 100% unit-tested and the real I/O is integration-only —
the same discipline as `PalworldServer`'s injectable `HttpClient`.

Mapping:

- `status()` → `DSServerStatistics` → `Online { players: playersInGame, version: build }`;
  any transport failure → `Unreachable`.
- `getActivePlayers()` → `DSListPlayers` → `playerInfo[]` filtered to `inGame === true` (the list
  includes every player the save has ever seen), `playerName` → `name`, `playerGuid` → `playerId`.
- `saveAndShutdown({ graceSeconds })` → `DSSaveGame`, wait the grace (injectable `sleep` — the
  adapter is shell-side, timers are legal here), then `DSServerShutdown`. Where Palworld delegates
  the grace to the server (`waittime`), Astroneer's shutdown is immediate, so the adapter owns the
  wait. The `message` option is accepted and ignored: no broadcast exists — recorded honestly
  rather than faked.

### D2 — Connect-per-command transport, never a held session

Because the console accepts a single client, the transport (`AstroneerConsole`) opens a socket
**per command**, authenticates, sends one line, reads one response (or just flushes, for
fire-and-forget commands), and closes. Nothing in the platform squats the one slot: the in-VM
agent, a CLI and a probe can interleave. Two verbs: `query(cmd)` (resolves with the first
`\r\n`-terminated JSON line) and `send(cmd)` (resolves on flush — `DSSaveGame`/`DSServerShutdown`
answer nothing useful and may close the socket themselves).

### D3 — The composition root is a sibling, not a fork

`apps/astroneer-local` mirrors `palworld-local` (DockerCompute + LocalArchive + console comms +
the same `WatchEngine`), differing ONLY in its spec (image, env, ports) and in wiring
`AstroneerServer` where `PalworldServer` stood. The server image is a community Wine wrapper —
chosen in the app config, invisible to every adapter. Cloud composition roots (GCE/Discord) are
the same substitution against the existing platform and follow once the local slice is proven,
per the project's local-before-cloud discipline.

### D4 — What would falsify Milestone 6

The milestone claim fails if integrating Astroneer requires touching `core`, `test-support`'s
contracts, or any existing adapter. The shared `gameContract` runs unchanged against
`AstroneerServer` (fake transport in unit, a real server in integration) — same bar Palworld met.

## Alternatives considered

- **Minecraft** — the cleanest candidate (native RCON, first-class image), and for exactly that
  reason a weaker proof; and it is not the game this group plays. The platform exists to serve the
  group.
- **A held console session with reconnect logic** (instead of D2) — a persistent client owns the
  single slot and starves every other caller; reconnect state machines for a one-line query are
  complexity with negative value.
- **Emulating the grace via kick-warnings** — there is no broadcast/kick-message surface worth the
  contortion; the honest adapter waits silently.

## Consequences

- New package `packages/adapters/game-astroneer` (unit 100% + shared contract + env-gated
  integration test) and new app `apps/astroneer-local`.
- The `message` option of `saveAndShutdown` is a no-op for Astroneer — acceptable within the port
  contract (it is already optional).
- The Wine-based server image is heavier and slower to boot than Palworld's native one — a
  composition/ops fact, invisible to the domain; the watch loop's existing timeouts are config.
- Cloud rollout (an `astroneer` deployment on the ADR 0015 platform) is a follow-up composition
  exercise, not new architecture.
