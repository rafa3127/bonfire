// Runs the reusable port contracts against the fakes (unit). The same `*Contract` functions run
// against the real adapters in their *.integration.test.ts files.

import { archiveContract, commsContract, computeContract, gameContract } from './contracts/index.js';
import { FakeArchive, FakeComms, FakeCompute, FakeGameServer } from './fakes/index.js';

computeContract('FakeCompute', () => new FakeCompute());

gameContract('FakeGameServer', () => {
  const game = new FakeGameServer();
  game.setPlayers([{ name: 'Ash' }, { name: 'Solaire' }]);
  return game;
});

commsContract('FakeComms', () => new FakeComms());

archiveContract('FakeArchive', () => new FakeArchive());
