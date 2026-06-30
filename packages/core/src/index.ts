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

// Use-cases — orchestration over the ports (see ADR 0004).
export { executeCommands } from './usecases/execute-commands.js';
export type { ExecutorPorts, RuntimeContext } from './usecases/execute-commands.js';

// Hibernation use-cases — decoupled persistence (see ADR 0006; coldStore added for the watchdog, 0013 D4).
export { hibernate, coldStore, wake } from './usecases/hibernate.js';
export type { HibernationPorts, ColdStorePorts } from './usecases/hibernate.js';

// Ports (hexagonal boundary) — interfaces only, implemented by adapters + fakes.
export type {
  ComputePort,
  ComputeSpec,
  ComputeHandle,
  ComputeState,
  PortMapping,
  VolumeMount,
  GameServerPort,
  GameStatus,
  PlayerInfo,
  CommunicationPort,
  InboundCommand,
  ArchivePort,
  ArchiveHandle,
  StateBlob,
} from './ports/index.js';
