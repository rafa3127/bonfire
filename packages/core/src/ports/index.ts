// Barrel for the 3 hexagonal ports. These are interfaces only (no runtime): each has >=2
// implementations from day 1 (a real-local adapter + a fake in test-support).

export type {
  ComputePort,
  ComputeSpec,
  ComputeHandle,
  ComputeState,
  PortMapping,
  VolumeMount,
} from './compute.js';
export type { GameServerPort, GameStatus, PlayerInfo } from './game.js';
export type { CommunicationPort, InboundCommand } from './comms.js';
export type { ArchivePort, ArchiveHandle, StateBlob } from './archive.js';
