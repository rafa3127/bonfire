---
status: accepted
date: 2026-06-10
---

# ADR 0001 — Naming and domain language

## Context

The product needs a marketable name. What it does: anyone in the group "turns on" a server on
demand and, when no one is playing, it "turns off" by itself. A fire/signal metaphor maps well to
the on/off cycle and to the savings from inactivity.

## Decision

**Bonfire**. Themed domain verbs (Dark Souls / LOTR): `kindle` = start, `rest` = stop.
Session states: `DARK → KINDLING → LIT → EMBERS → DARK`. The `EMBERS` state models the grace
window before the automatic shutdown caused by inactivity.

## Alternatives considered

- **Beacon** — "light the signal, the party gathers"; clean but more generic/overused.
- **Ember** — emphasizes the savings (idle server = ember); good angle but weaker identity.
- **Hearth** — cozy "home server" vibe; warmer but less gamer-oriented.

## Consequences

- The domain vocabulary uses the game verbs (`kindle`/`rest`) and the bonfire-themed states in
  `core` and in the CLI (`bonfire kindle palworld`, `bonfire rest`, `watch`).
- The brand connects with a gamer audience (Dark Souls: resting at / kindling the bonfire).
