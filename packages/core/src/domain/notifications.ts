// Domain-level notifications. Produced by `reduce` (wrapped in a `Notify` command) and consumed
// by CommunicationPort adapters. Pure data — no behavior, no I/O.
// Source of truth: docs/01-architecture.md (the 3 ports) + docs/03-domain-spec.md (when each fires).

export type DomainNotification =
  | { tag: 'StateChanged'; from: string; to: string }
  | { tag: 'PlayersUpdate'; count: number }
  | { tag: 'GoingDark'; reason: 'idle' | 'operator' }
  | { tag: 'Error'; message: string };
