import { describe, expect, it } from 'vitest';
import type { CommunicationPort, GameServerPort, SessionConfig } from '@bonfire/core';
import { FakeComms, FakeCompute, FakeGameServer } from '@bonfire/test-support';
import { WatchEngine } from './watch-engine.js';

const cfg: SessionConfig = {
  emberGraceMs: 300_000,
  kindleTimeoutMs: 120_000,
  dousingTimeoutMs: 60_000,
  unreachableGraceMs: 90_000,
  defaultGraceSeconds: 30,
};
const spec = { name: 'palworld', image: 'img:latest', env: {}, ports: [], volumes: [] };

const t0 = new Date('2026-06-14T12:00:00.000Z');
const at = (ms: number): Date => new Date(t0.getTime() + ms);

function makeEngine() {
  const compute = new FakeCompute();
  const game = new FakeGameServer();
  const comms = new FakeComms();
  const engine = new WatchEngine({ compute, game, comms }, cfg, spec);
  return { engine, compute, game, comms };
}

describe('WatchEngine', () => {
  it('kindle provisions and powers on (via feedback events)', async () => {
    const { engine, compute, comms } = makeEngine();
    await engine.dispatch({ tag: 'Kindle', at: at(0) });
    expect(engine.currentState.tag).toBe('Kindling');
    expect(compute.calls.provision).toHaveLength(1);
    expect(compute.calls.powerOn).toHaveLength(1);
    expect(comms.notifications).toContainEqual({ tag: 'StateChanged', from: 'Dark', to: 'Kindling' });
  });

  it('does not leave Kindling while the server is unreachable', async () => {
    const { engine, game } = makeEngine();
    await engine.dispatch({ tag: 'Kindle', at: at(0) });
    game.setReachable(false); // still booting
    await engine.poll(at(1000));
    expect(engine.currentState.tag).toBe('Kindling');
  });

  it('runs the full cycle: kindle -> LIT -> idle -> auto-rest -> DARK', async () => {
    const { engine, compute, game, comms } = makeEngine();

    // kindle: Dark -> Kindling (provisioned + powered on)
    await engine.dispatch({ tag: 'Kindle', at: at(0) });

    // players connect; the next poll observes them -> LIT
    game.setPlayers([{ name: 'Ash' }, { name: 'Solaire' }]);
    await engine.poll(at(1_000));
    expect(engine.currentState).toMatchObject({ tag: 'Lit', players: 2 });

    // everyone leaves -> EMBERS (grace starts at this poll's time)
    game.setPlayers([]);
    await engine.poll(at(2_000));
    expect(engine.currentState.tag).toBe('Embers');

    // still within grace -> stays EMBERS
    await engine.poll(at(2_000 + cfg.emberGraceMs - 1));
    expect(engine.currentState.tag).toBe('Embers');

    // grace elapses -> DOUSING with a clean save-and-shutdown
    await engine.poll(at(2_000 + cfg.emberGraceMs));
    expect(engine.currentState).toMatchObject({ tag: 'Dousing', reason: 'idle' });
    expect(game.calls.saveAndShutdown).toEqual([{ graceSeconds: cfg.defaultGraceSeconds }]);

    // the container exits after the save; the next poll observes it stopped -> DARK
    const handle = engine.runtimeContext.handle;
    if (handle === undefined) throw new Error('expected a provisioned handle');
    await compute.powerOff(handle);
    await engine.poll(at(2_000 + cfg.emberGraceMs + 1_000));
    expect(engine.currentState.tag).toBe('Dark');

    expect(comms.notifications).toContainEqual({ tag: 'GoingDark', reason: 'idle' });
  });

  it('reignites: a player returning during EMBERS goes back to LIT without shutting down', async () => {
    const { engine, game } = makeEngine();
    await engine.dispatch({ tag: 'Kindle', at: at(0) });
    game.setPlayers([{ name: 'Ash' }]);
    await engine.poll(at(1_000));
    game.setPlayers([]);
    await engine.poll(at(2_000));
    expect(engine.currentState.tag).toBe('Embers');

    game.setPlayers([{ name: 'Ash' }]); // comes back before grace
    await engine.poll(at(2_000 + cfg.emberGraceMs - 1));
    expect(engine.currentState).toMatchObject({ tag: 'Lit', players: 1 });
  });

  it('manual rest from LIT triggers a clean save-and-shutdown', async () => {
    const { engine, game } = makeEngine();
    await engine.dispatch({ tag: 'Kindle', at: at(0) });
    game.setPlayers([{ name: 'Ash' }]);
    await engine.poll(at(1_000));
    expect(engine.currentState.tag).toBe('Lit');

    await engine.dispatch({ tag: 'Rest', at: at(2_000) });
    expect(engine.currentState).toMatchObject({ tag: 'Dousing', reason: 'operator' });
    expect(game.calls.saveAndShutdown).toEqual([{ graceSeconds: cfg.defaultGraceSeconds }]);
  });

  it('forces a power-off when the server is unreachable past the grace, without a save', async () => {
    const { engine, game, comms } = makeEngine();
    await engine.dispatch({ tag: 'Kindle', at: at(0) });
    game.setPlayers([{ name: 'Ash' }]);
    await engine.poll(at(1_000));
    expect(engine.currentState.tag).toBe('Lit');

    // the game REST stops answering mid-session
    game.setReachable(false);
    await engine.poll(at(2_000)); // arms the unreachable countdown
    expect(engine.currentState).toMatchObject({ tag: 'Lit' });

    await engine.poll(at(2_000 + cfg.unreachableGraceMs - 1)); // still within grace
    expect(engine.currentState.tag).toBe('Lit');

    await engine.poll(at(2_000 + cfg.unreachableGraceMs)); // grace elapses -> forced power-off -> Dark
    expect(engine.currentState.tag).toBe('Dark');
    expect(game.calls.saveAndShutdown).toEqual([]); // never tries to save a dead server (invariant 8)
    expect(comms.notifications).toContainEqual({ tag: 'Error', message: 'server unreachable' });
  });

  it('does nothing when polled while Dark (nothing to observe yet)', async () => {
    const { engine, compute } = makeEngine();
    await engine.poll(at(0));
    expect(engine.currentState.tag).toBe('Dark');
    expect(compute.calls.getState).toEqual([]); // never probed the world while Dark
  });

  it('keeps polling even when the error sink itself throws (resilience is total)', async () => {
    const compute = new FakeCompute();
    const throwingGame: GameServerPort = {
      async status() {
        throw new Error('boom');
      },
      async getActivePlayers() {
        throw new Error('boom');
      },
      async saveAndShutdown() {
        throw new Error('boom');
      },
    };
    // A comms sink that fails on the Error notification but lets the kindle StateChanged through,
    // so the engine reaches a watching state and then hits the failing sink during poll().
    const brittleComms: CommunicationPort = {
      // eslint-disable-next-line require-yield
      async *receiveCommands() {
        return;
      },
      async notify(notification) {
        if (notification.tag === 'Error') throw new Error('sink down');
      },
    };
    const engine = new WatchEngine({ compute, game: throwingGame, comms: brittleComms }, cfg, spec);
    await engine.dispatch({ tag: 'Kindle', at: at(0) });

    // status() throws -> notifyError -> comms.notify throws too -> both swallowed, loop survives.
    await expect(engine.poll(at(1_000))).resolves.toBeUndefined();
    expect(engine.currentState.tag).toBe('Kindling');
  });

  it('survives a thrown port call and surfaces it (the loop never dies)', async () => {
    const compute = new FakeCompute();
    const comms = new FakeComms();
    const throwingGame: GameServerPort = {
      async status() {
        throw new Error('boom');
      },
      async getActivePlayers() {
        throw new Error('boom');
      },
      async saveAndShutdown() {
        throw new Error('boom');
      },
    };
    const engine = new WatchEngine({ compute, game: throwingGame, comms }, cfg, spec);
    await engine.dispatch({ tag: 'Kindle', at: at(0) }); // Kindling (game not touched yet)

    await expect(engine.poll(at(1_000))).resolves.toBeUndefined(); // status() throws -> caught
    expect(engine.currentState.tag).toBe('Kindling'); // still alive, unchanged
    expect(comms.notifications).toContainEqual({ tag: 'Error', message: 'boom' });
  });

  it('stringifies a non-Error throw when surfacing it', async () => {
    const compute = new FakeCompute();
    const comms = new FakeComms();
    const oddGame: GameServerPort = {
      async status() {
        throw 'plain string failure';
      },
      async getActivePlayers() {
        return [];
      },
      async saveAndShutdown() {},
    };
    const engine = new WatchEngine({ compute, game: oddGame, comms }, cfg, spec);
    await engine.dispatch({ tag: 'Kindle', at: at(0) });

    await engine.poll(at(1_000));
    expect(comms.notifications).toContainEqual({ tag: 'Error', message: 'plain string failure' });
  });

  it('stays in Dousing while the container is still shutting down (not yet stopped)', async () => {
    const { engine, game } = makeEngine();
    await engine.dispatch({ tag: 'Kindle', at: at(0) });
    game.setPlayers([{ name: 'Ash' }]);
    await engine.poll(at(1_000)); // LIT
    await engine.dispatch({ tag: 'Rest', at: at(2_000) }); // -> Dousing (operator)
    expect(engine.currentState.tag).toBe('Dousing');

    // The container has NOT stopped yet (still Running): the poll observes it and waits.
    await engine.poll(at(3_000));
    expect(engine.currentState.tag).toBe('Dousing');
  });
});
