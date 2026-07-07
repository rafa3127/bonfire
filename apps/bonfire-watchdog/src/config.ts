// Env parsing for the watchdog composition root (ADR 0013 D3). Names mirror palworld-gce where the
// meaning is the same (GCP_PROJECT/GCP_ZONE/GCS_BUCKET/NETWORK_TAG) so one platform .env can feed both.
// The project is required and the archive/heartbeat buckets are required: a reaper with a mis-wired
// target must fail at boot, not sweep the wrong thing.

import { z } from 'zod';
import type { SweepConfig } from '@bonfire/watchdog';

const EnvSchema = z.object({
  // GCP target — the zone the platform provisions game VMs into (the sweep is zone-scoped).
  GCP_PROJECT: z.string().min(1, 'GCP_PROJECT is required'),
  GCP_ZONE: z.string().default('us-central1-a'), // capacity-proven; keep in step with palworld-gce
  GCS_BUCKET: z.string().min(1, 'GCS_BUCKET is required'), // world archives (the hibernate target)
  NETWORK_TAG: z.string().default('bonfire-game'), // the marker that identifies Bonfire game VMs

  // The leak signal (ADR 0013 D5): where the in-VM agents publish their heartbeats.
  HEARTBEAT_BUCKET: z.string().min(1, 'HEARTBEAT_BUCKET is required'),
  HEARTBEAT_PREFIX: z.string().default('heartbeats/'),

  // Sweep thresholds (ADR 0013 D4). Defaults assume the agent publishes every ~30s and the Scheduler
  // fires every 10-15 min: a RUNNING VM silent for 10 min has a dead watcher; a VM parked for 30 min
  // is not coming back on its own.
  HIBERNATE_GRACE_MS: z.coerce.number().int().positive().default(1_800_000),
  STALE_HEARTBEAT_MS: z.coerce.number().int().positive().default(600_000),

  PORT: z.coerce.number().int().positive().default(8080), // Cloud Run injects PORT
});

export interface WatchdogConfig {
  gcp: { project: string; zone: string };
  archiveBucket: string;
  heartbeat: { bucket: string; prefix: string };
  networkTag: string;
  sweep: SweepConfig;
  port: number;
}

export function loadConfig(env: Record<string, string | undefined>): WatchdogConfig {
  const e = EnvSchema.parse(env);
  return {
    gcp: { project: e.GCP_PROJECT, zone: e.GCP_ZONE },
    archiveBucket: e.GCS_BUCKET,
    heartbeat: { bucket: e.HEARTBEAT_BUCKET, prefix: e.HEARTBEAT_PREFIX },
    networkTag: e.NETWORK_TAG,
    sweep: { hibernateGraceMs: e.HIBERNATE_GRACE_MS, staleHeartbeatMs: e.STALE_HEARTBEAT_MS },
    port: e.PORT,
  };
}
