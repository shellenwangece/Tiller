// `node --import <this file> FILE.ts [args]`: the one way to run a TypeScript file of this repository through tsx: the checks,
// the CLI, the daemon and what the daemon starts. tsx itself uses the temp folder: it looks there for a pipe before it
// runs anything, and reads and cleans its cache there, and a node process cannot end before its last file operation has. With
// /tmp on a disk that stands still, nothing began and nothing ended for as long as that took (REQ-489, REQ-507).
//
// So tsx gets a private folder name in RAM, where the machine has that, and no cache. Nothing is ever made under that name:
// there is nothing to clean up, also after a kill. Without the cache a start transforms its files again (about 1 s for the
// whole daemon). tsx reads both settings once, while it loads; what runs then, and what that starts, gets its own back.
import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';

const RAM = '/dev/shm';
const own = { TMPDIR: process.env.TMPDIR, TSX_DISABLE_CACHE: process.env.TSX_DISABLE_CACHE };
process.env.TSX_DISABLE_CACHE = '1';
try {
  accessSync(RAM, constants.W_OK);
  process.env.TMPDIR = `${RAM}/tiller-tsx-${randomUUID()}`;
} catch {
  // no such folder on this machine: tsx looks in the normal one
}
await import('tsx');
for (const [k, v] of Object.entries(own)) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}
