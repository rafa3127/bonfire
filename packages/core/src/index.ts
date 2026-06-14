// @bonfire/core — pure domain + port interfaces. ZERO external deps, no timers.
// Public surface of the package. The domain (state machine + inactivity policy) is implemented in
// ./domain/*; the 3 port interfaces will be added alongside as Milestone 1 progresses.

// Wiring marker: kept so composition roots can prove they see this layer (compiles empty).
export const CORE_PACKAGE = '@bonfire/core' as const;

export type {
  SessionState,
  SessionEvent,
  SessionCommand,
  SessionConfig,
  ReduceResult,
} from './domain/session.js';
export type { DomainNotification } from './domain/notifications.js';
export type { IdleDecision, ActivityInput } from './domain/activity.js';

export { reduce } from './domain/reduce.js';
export { evaluateActivity } from './domain/activity.js';
