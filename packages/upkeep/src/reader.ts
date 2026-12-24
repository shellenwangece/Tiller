// The reading process with what this part asks it beyond the core's sources: the reports of the nightly tests.
import { main, type Ask } from '../../factory/src/outside/reader.ts';
import { readNightly } from './jobs/nightly-read.ts';
import { JobSettings } from './jobs/settings.ts';
import { join } from 'node:path';

export const askNightly: Ask = (q, { settings, json, home }) => {
  const night = settings.github.nightly && q.source === `nightly:${String(settings.github.nightly.repo)}` ? JobSettings.parse(settings).github.nightly : undefined;
  return night && readNightly({ ...night, tests: q.tests ?? [], runs: q.runs ?? [] }, { json, dir: join(home, 'nightly-reports') });
};

if (process.argv[1] === import.meta.filename) main([askNightly]);
