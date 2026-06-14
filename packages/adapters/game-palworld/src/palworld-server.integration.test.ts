// Integration: runs the shared GameServerPort contract against a REAL Palworld dedicated server
// (REST API enabled). It does NOT provision anything — that is the compute layer's job; this test
// only verifies the adapter speaks the real REST API. Run with `pnpm test:integration`.
//
// Prerequisites:
//   1. A running Palworld server with the REST API on (RestAPIEnabled, port 8212) — e.g.
//      `docker compose -f infra/palworld/docker-compose.yml up -d` and wait for it to finish booting
//      (first boot downloads via SteamCMD — minutes).
//   2. Export the admin password:  BONFIRE_ADMIN_PASSWORD=<your AdminPassword>
//      Optionally BONFIRE_PALWORLD_REST_URL (default http://127.0.0.1:8212).
//
// WARNING: the contract includes saveAndShutdown — this WILL save and shut the server down. Only
// run it against a throwaway test server, not one you care about.

import { describe, it } from 'vitest';
import { gameContract } from '@bonfire/test-support';
import { PalworldServer } from './palworld-server.js';

const adminPassword = process.env['BONFIRE_ADMIN_PASSWORD'];
const baseUrl = process.env['BONFIRE_PALWORLD_REST_URL'] ?? 'http://127.0.0.1:8212';

if (adminPassword !== undefined && adminPassword !== '') {
  gameContract('PalworldServer (live REST)', () => new PalworldServer({ baseUrl, adminPassword }));
} else {
  describe.skip('GameServerPort contract — PalworldServer (live)', () => {
    it('set BONFIRE_ADMIN_PASSWORD (and a running Palworld server) to run this', () => {
      // intentionally skipped: no live server configured
    });
  });
}
