#!/usr/bin/env node
// bonfire-watchdog — the external sweep plane (ADR 0013 D3/D4): a Cloud Run service Cloud Scheduler
// pings at low frequency. Each POST /sweep enumerates the Bonfire servers in the zone and applies the
// policy: a VM parked past the grace is cold-stored (auto-hibernate-on-idle, ADR 0010 D2), a RUNNING VM
// whose heartbeat went stale is force-stopped (the anti-leak backstop). It composes the SAME adapters
// and core use-cases the CLI uses — @bonfire/watchdog only adds the sweep policy; nothing here
// re-implements lifecycle logic.

import { pino } from 'pino';
import { GcsArchive } from '@bonfire/archive-gcs';
import { GceCompute, GceInstanceLister } from '@bonfire/compute-gce';
import { GcsHeartbeat } from '@bonfire/heartbeat-gcs';
import { runSweep, type SweepPorts } from '@bonfire/watchdog';
import { loadConfig } from './config.js';
import { createWatchdogServer } from './server.js';

const config = loadConfig(process.env);
const log = pino({ level: process.env['LOG_LEVEL'] ?? 'info' });

// ADC authenticates every client: locally via `gcloud auth application-default login`, on Cloud Run
// via the service's runtime SA (which is also what the hibernate path's `gcloud compute ssh` uses).
const { project, zone } = config.gcp;
const ports: SweepPorts = {
  lister: new GceInstanceLister({ project, zone, networkTag: config.networkTag }),
  heartbeat: new GcsHeartbeat(config.heartbeat.bucket, { prefix: config.heartbeat.prefix }),
  compute: new GceCompute({ project, zone }),
  archive: new GcsArchive(config.archiveBucket),
};

const server = createWatchdogServer({ sweep: (now) => runSweep(ports, config.sweep, now), log });
server.listen(config.port, () => {
  log.info(`watchdog listening on :${config.port} (project ${project}, zone ${zone}, tag '${config.networkTag}')`);
});
