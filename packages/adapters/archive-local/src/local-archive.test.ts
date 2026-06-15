// Runs the shared ArchivePort contract against the real LocalArchive, using a fresh temp directory
// per subject (real filesystem, but fast/deterministic -> unit). Each created dir is removed after.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveContract } from '@bonfire/test-support';
import { LocalArchive } from './local-archive.js';

const created: string[] = [];

archiveContract(
  'LocalArchive',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bonfire-archive-'));
    created.push(dir);
    return new LocalArchive(dir);
  },
  {
    afterEach: async () => {
      await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    },
  },
);
