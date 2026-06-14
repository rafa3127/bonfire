import { describe, expect, it } from 'vitest';
import type { SessionConfig } from '@bonfire/core';
import { FakeComms, FakeCompute, FakeGameServer } from '@bonfire/test-support';
import { WatchEngine } from './watch-engine.js';

const cfg: SessionConfig = {
  emberGraceMs: 300_000,
  kindleTimeoutMs: 120_000,
  dousingTimeoutMs: 60_000,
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
});
