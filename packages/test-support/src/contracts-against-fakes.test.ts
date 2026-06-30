// Runs the reusable port contracts against the fakes (unit). The same `*Contract` functions run
// against the real adapters in their *.integration.test.ts files.

import {
  archiveContract,
  commsContract,
  computeContract,
  gameContract,
  heartbeatContract,
} from './contracts/index.js';
import { FakeArchive, FakeComms, FakeCompute, FakeGameServer, FakeHeartbeat } from './fakes/index.js';

computeContract('FakeCompute', () => new FakeCompute(), {
  // a published port so the address assertion runs in the unit suite too
  spec: { name: 'fake', image: 'img:latest', env: {}, ports: [{ port: 8211, protocol: 'udp' }], volumes: [] },
});

gameContract('FakeGameServer', () => {
  const game = new FakeGameServer();
  game.setPlayers([{ name: 'Ash' }, { name: 'Solaire' }]);
  return game;
});

commsContract('FakeComms', () => new FakeComms());

archiveContract('FakeArchive', () => new FakeArchive());

heartbeatContract('FakeHeartbeat', () => new FakeHeartbeat());
