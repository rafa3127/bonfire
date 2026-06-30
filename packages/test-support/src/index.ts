// @bonfire/test-support — shared fakes + reusable port contract tests. The contracts import vitest,
// so this package is only ever consumed from a test context (unit here, integration in adapters).

export const TEST_SUPPORT_PACKAGE = '@bonfire/test-support' as const;

export { FakeCompute, FakeGameServer, FakeComms, FakeArchive, FakeHeartbeat } from './fakes/index.js';
export type { FakeComputeOptions, FakeHeartbeatOptions } from './fakes/index.js';
export {
  computeContract,
  gameContract,
  commsContract,
  archiveContract,
  heartbeatContract,
} from './contracts/index.js';
export type { HeartbeatSubject, HeartbeatContractOptions } from './contracts/index.js';
