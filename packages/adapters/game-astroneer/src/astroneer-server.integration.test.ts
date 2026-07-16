// Integration: runs the shared GameServerPort contract against a REAL Astroneer dedicated server's
// console. It does NOT provision anything — that is the compute layer's job; this test only
// verifies the adapter speaks the real console protocol. Run with `pnpm test:integration`.
//
// Prerequisites:
//   1. A running Astroneer dedicated server with the console enabled: ConsolePort (and ideally
//      ConsolePassword) set in Astro/Saved/Config/WindowsServer/AstroServerSettings.ini — e.g. the
//      astroneer-local compose/app (first boot downloads via SteamCMD under Wine — long).
//   2. Export the console settings:
//        BONFIRE_ASTRONEER_CONSOLE_PORT=<ConsolePort>
//        BONFIRE_ASTRONEER_CONSOLE_PASSWORD=<ConsolePassword>   (omit if none)
//        BONFIRE_ASTRONEER_HOST=<host>                          (default 127.0.0.1)
//
// WARNING: the contract includes saveAndShutdown — this WILL save and shut the server down. Only
// run it against a throwaway test server, not one you care about.

import { describe, it } from 'vitest';
import { gameContract } from '@bonfire/test-support';
import { AstroneerServer } from './astroneer-server.js';

const consolePort = process.env['BONFIRE_ASTRONEER_CONSOLE_PORT'];
const consolePassword = process.env['BONFIRE_ASTRONEER_CONSOLE_PASSWORD'];
const host = process.env['BONFIRE_ASTRONEER_HOST'] ?? '127.0.0.1';

if (consolePort !== undefined && consolePort !== '') {
  gameContract(
    'AstroneerServer (live console)',
    () =>
      new AstroneerServer({
        host,
        consolePort: Number(consolePort),
        ...(consolePassword !== undefined && consolePassword !== '' ? { consolePassword } : {}),
      }),
  );
} else {
  describe.skip('GameServerPort contract — AstroneerServer (live)', () => {
    it('set BONFIRE_ASTRONEER_CONSOLE_PORT (and a running Astroneer server) to run this', () => {
      // intentionally skipped: no live server configured
    });
  });
}
