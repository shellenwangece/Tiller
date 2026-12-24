// The settings of the merging, in `settings.outside` beside those of the readings. What release, nightly tests and cleaning
// take on top is in packages/upkeep.
import { z } from 'zod';

export const githubRepo = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
export const workflowFile = z.string().regex(/^[\w.-]+\.ya?ml$/);
const count = z.number().int().min(1);

export const JobSettings = z.object({
  github: z.object({
    /** The rest of it is the reader's. `merge`: Tiller merges there itself. */
    automerge: z.object({
      repo: githubRepo, base: z.string(), merge: z.boolean().default(false),
      /** With it, and `merge`, Tiller starts the write-time review itself. `command`: the Codex CLI. */
      review: z.strictObject({ command: z.string().min(1), model: z.string().optional(), at_once: count.default(2), max_minutes: count.default(45) }).optional(),
    }).optional(),
    /** By repository: what happens to a green pull request nobody merged. Without a rule: `ask`. */
    merge_rules: z.record(githubRepo, z.enum(['auto', 'ask'])).default({}),
  }).default({ merge_rules: {} }),
  /** Of the release the merging reads only what it must never touch. */
  release: z.object({ repo: githubRepo.optional(), branch: z.string().default('main') }).default({ branch: 'main' }),
});
export type JobSettings = z.output<typeof JobSettings>;
