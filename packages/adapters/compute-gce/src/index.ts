// @bonfire/compute-gce — ComputePort over Google Compute Engine (GceCompute).
export { GceCompute } from './gce-compute.js';
export type { GceComputeOptions } from './gce-compute.js';

// In-VM idle-watcher building blocks (ADR 0010): self-identify off the metadata server, then watch
// and stop the very VM the agent runs on.
export { SelfCompute } from './self-compute.js';
export { fetchSelfIdentity, parseZone } from './self-identity.js';
export type { SelfIdentity, FetchLike, MetadataResponse } from './self-identity.js';
