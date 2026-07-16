// @bonfire/compute-gce — ComputePort over Google Compute Engine (GceCompute).
export { GceCompute } from './gce-compute.js';
export type { GceComputeOptions } from './gce-compute.js';

// In-VM idle-watcher building blocks (ADR 0010): self-identify off the metadata server, then watch
// and stop the very VM the agent runs on.
export { SelfCompute } from './self-compute.js';
export { fetchExternalIp, fetchSelfIdentity, parseZone } from './self-identity.js';
export type { SelfIdentity, FetchLike, MetadataResponse } from './self-identity.js';

// Watchdog building block (ADR 0013 D3): enumerate the Bonfire servers in the zone for the sweep.
export { GceInstanceLister } from './gce-instance-lister.js';
export type { GceInstanceListerOptions } from './gce-instance-lister.js';
