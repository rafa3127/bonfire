// Wiring for the GameServerPort against a cloud VM. Unlike the local app, the host is not configured —
// it is the VM's dynamic external IP, resolved at runtime from ComputeState.address and passed in here.

import { PalworldServer } from '@bonfire/game-palworld';
import type { GameServerPort } from '@bonfire/core';

export function createGameServer(host: string, restPort: number, adminPassword: string): GameServerPort {
  // Plain HTTP: Palworld's REST API offers no TLS. In the cloud this means the Basic-auth credential
  // (ADMIN_PASSWORD) crosses the network in the clear, so the REST/RCON ports MUST NOT be exposed to
  // the public internet. That firewall IS in place (ADR 0011): the startup script opens only the UDP
  // game port on the COS host, REST/RCON stay host-closed (default-deny), and the in-VM agent reaches
  // REST over loopback. The in-VM agent, not this path, is what talks to REST in production.
  return new PalworldServer({ baseUrl: `http://${host}:${restPort}`, adminPassword });
}
