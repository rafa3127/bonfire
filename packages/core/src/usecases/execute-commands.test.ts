import { describe, expect, it } from 'vitest';
import { executeCommands, type ExecutorPorts, type RuntimeContext } from './execute-commands.js';
import type { CommunicationPort } from '../ports/comms.js';
import type { ComputeHandle, ComputePort, ComputeSpec } from '../ports/compute.js';
import type { GameServerPort } from '../ports/game.js';

const spec: ComputeSpec = { name: 'palworld', image: 'img:latest', env: {}, ports: [], volumes: [] };
const handle: ComputeHandle = { id: 'container-1' };

// Recording test doubles: every port call is appended to `calls` so we can assert what ran and in
// what order. Inline (not from test-support) to keep core free of a dependency cycle.
function makePorts(): { ports: ExecutorPorts; calls: string[] } {
  const calls: string[] = [];
  const compute: ComputePort = {
    async provision(s) {
      calls.push(`provision:${s.name}`);
      return handle;
    },
    async powerOn(h) {
      calls.push(`powerOn:${h.id}`);
    },
    async powerOff(h, opts) {
      calls.push(`powerOff:${h.id}:${opts?.forced ? 'forced' : 'graceful'}`);
    },
    async getState(h) {
      calls.push(`getState:${h.id}`);
      return { tag: 'Running', health: 'healthy' };
    },
  };
  const game: GameServerPort = {
    async status() {
      calls.push('status');
      return { tag: 'Online', players: 0 };
    },
    async getActivePlayers() {
      calls.push('getActivePlayers');
      return [];
    },
    async saveAndShutdown(o) {
      calls.push(`saveAndShutdown:${o.graceSeconds}`);
    },
  };
  const comms: CommunicationPort = {
    // eslint-disable-next-line require-yield
    async *receiveCommands() {
      return;
    },
    async notify(n) {
      calls.push(`notify:${n.tag}`);
    },
  };
  return { ports: { compute, game, comms }, calls };
}

describe('executeCommands', () => {
  it('Provision calls compute.provision and stores the handle in the context', async () => {
    const { ports, calls } = makePorts();
    const ctx = await executeCommands([{ tag: 'Provision' }], ports, { spec });
    expect(calls).toEqual(['provision:palworld']);
    expect(ctx.handle).toEqual(handle);
  });

  it('threads the handle from Provision to a later PowerOn', async () => {
    const { ports, calls } = makePorts();
    await executeCommands([{ tag: 'Provision' }, { tag: 'PowerOn' }], ports, { spec });
    expect(calls).toEqual(['provision:palworld', 'powerOn:container-1']);
  });

  it('PowerOff passes the forced flag through to the port', async () => {
    const { ports, calls } = makePorts();
    await executeCommands([{ tag: 'PowerOff', forced: true }], ports, { spec, handle });
    expect(calls).toEqual(['powerOff:container-1:forced']);
  });

  it('PowerOff without forced is a graceful stop', async () => {
    const { ports, calls } = makePorts();
    await executeCommands([{ tag: 'PowerOff', forced: false }], ports, { spec, handle });
    expect(calls).toEqual(['powerOff:container-1:graceful']);
  });

  it('SaveAndShutdown forwards graceSeconds', async () => {
    const { ports, calls } = makePorts();
    await executeCommands([{ tag: 'SaveAndShutdown', graceSeconds: 30 }], ports, { spec, handle });
    expect(calls).toEqual(['saveAndShutdown:30']);
  });

  it('Notify forwards the notification to comms', async () => {
    const { ports, calls } = makePorts();
    await executeCommands(
      [{ tag: 'Notify', notification: { tag: 'GoingDark', reason: 'idle' } }],
      ports,
      { spec, handle },
    );
    expect(calls).toEqual(['notify:GoingDark']);
  });

  it('QueryPlayers is a no-op (observation is driven by the poll loop)', async () => {
    const { ports, calls } = makePorts();
    await executeCommands([{ tag: 'QueryPlayers' }], ports, { spec, handle });
    expect(calls).toEqual([]);
  });

  it('runs commands in order: SaveAndShutdown before PowerOff (clean shutdown)', async () => {
    const { ports, calls } = makePorts();
    await executeCommands(
      [{ tag: 'SaveAndShutdown', graceSeconds: 30 }, { tag: 'PowerOff', forced: false }],
      ports,
      { spec, handle },
    );
    expect(calls).toEqual(['saveAndShutdown:30', 'powerOff:container-1:graceful']);
  });

  it('throws when PowerOn/PowerOff run without a provisioned handle', async () => {
    const { ports } = makePorts();
    await expect(executeCommands([{ tag: 'PowerOn' }], ports, { spec })).rejects.toThrow(/handle/);
    await expect(
      executeCommands([{ tag: 'PowerOff', forced: true }], ports, { spec }),
    ).rejects.toThrow(/handle/);
  });

  it('returns the same context reference when no command changes it', async () => {
    const { ports } = makePorts();
    const ctx: RuntimeContext = { spec, handle };
    const out = await executeCommands([{ tag: 'Notify', notification: { tag: 'PlayersUpdate', count: 1 } }], ports, ctx);
    expect(out).toBe(ctx);
  });
});
