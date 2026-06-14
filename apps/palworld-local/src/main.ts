// palworld-local — composition root + CLI (commander). Imperative shell.
// Milestone 0 skeleton. In Milestone 1: env parsing (zod), instantiation of real adapters,
// wiring of use-cases and the `watch` loop (the clock/timer lives HERE, not in core).
import { CORE_PACKAGE } from '@bonfire/core';
import { COMPUTE_DOCKER_PACKAGE } from '@bonfire/compute-docker';
import { GAME_PALWORLD_PACKAGE } from '@bonfire/game-palworld';
import { COMMS_CONSOLE_PACKAGE } from '@bonfire/comms-console';

// Wiring marker: proves that the composition root sees all layers (compiles empty).
export const WIRED_PACKAGES = [
  CORE_PACKAGE,
  COMPUTE_DOCKER_PACKAGE,
  GAME_PALWORLD_PACKAGE,
  COMMS_CONSOLE_PACKAGE,
] as const;
