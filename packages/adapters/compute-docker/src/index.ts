// @bonfire/compute-docker — DockerCompute implements ComputePort (dockerode).

export const COMPUTE_DOCKER_PACKAGE = '@bonfire/compute-docker' as const;

export { DockerCompute } from './docker-compute.js';
export { toCreateOptions, toComputeState } from './mapping.js';
export type { ContainerCreateConfig, InspectLike } from './mapping.js';
