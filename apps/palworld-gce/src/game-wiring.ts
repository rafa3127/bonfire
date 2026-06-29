// Wiring for the GameServerPort against a cloud VM. Unlike the local app, the host is not configured —
// it is the VM's dynamic external IP, resolved at runtime from ComputeState.address and passed in here.

import { PalworldServer } from '@bonfire/game-palworld';
import type { GameServerPort } from '@bonfire/core';

export function createGameServer(host: string, restPort: number, adminPassword: string): GameServerPort {
  // Plain HTTP: Palworld's REST API offers no TLS. In the cloud this means the Basic-auth credential
  // (ADMIN_PASSWORD) crosses the network in the clear, so the REST/RCON ports MUST NOT be exposed to
  // the public internet — restrict them to the control plane via a firewall or an IAP/SSH tunnel
  // (ADR 0008). SECURITY FOLLOW-UP: that firewall is not in place yet; wire it together with the UDP
  // game-port rule before this path runs against a real public VM.
  return new PalworldServer({ baseUrl: `http://${host}:${restPort}`, adminPassword });
}
