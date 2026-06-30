// @bonfire/heartbeat — the player-status heartbeat port (types only). The in-VM agent publishes; the
// Discord front door and the idle/leak watchdog read. Real transports live in adapters (heartbeat-gcs).

export const HEARTBEAT_PACKAGE = '@bonfire/heartbeat' as const;

export type { Heartbeat, HeartbeatRecord, HeartbeatReader, HeartbeatPublisher } from './heartbeat.js';
