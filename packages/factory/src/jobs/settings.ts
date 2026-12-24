// The settings of the jobs, in `settings.outside` beside those of the readings. A wrong path is refused here, so that a slip
// cannot widen the reach of the cleaning.
import { z } from 'zod';
import { nameProblem, segments } from './clean-rules.ts';

const root = z.string().refine((p) => (segments(p)?.length ?? 0) >= 2 || ['/tmp', '/dev/shm'].includes(p), 'a clean absolute path, not a wide one');
const github = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const file = z.string().regex(/^[\w.-]+\.ya?ml$/);
const count = z.number().int().min(1);

const Clean = z.object({
  every_min: z.number().min(1).default(15),
  /** Only says what it would do. */
  dry_run: z.boolean().default(false),
  temp_roots: z.array(root).default(['/tmp', '/dev/shm']),
  /** More names that are ours, beside `tiller-*`: a literal start and one `?` per random character. `only`: ours when it holds nothing else. */
  temp_names: z.array(z.strictObject({ name: z.string(), only: z.array(z.string()).optional() }).superRefine((n, c) => {
    const bad = nameProblem(n);
    if (bad) c.addIssue({ code: 'custom', message: bad });
  })).default([]),
  /** Folders of agent sessions, `<root>/<project>/<session>`, and where the tool lists those that run. */
  scratch: z.strictObject({ root, sessions: z.string() }).optional(),
  repos: z.array(z.object({ repo: root, base: z.string().regex(/^[^-]/).default('main'), worktree_roots: z.array(root).min(1), keep_branches: z.array(z.string()).default([]) })).default([]),
  docker: z.strictObject({ cap_gb: z.number().min(1).max(10_000).default(20) }).optional(),
  /** Forgotten background work. `keep`: a part of the name of what stays and is not listed. */
  leftovers: z.union([z.literal(false), z.object({ keep: z.array(z.string().trim().min(1)).default([]), max_per_run: count.default(20) })]).default({ keep: [], max_per_run: 20 }),
  limits: z.object({ temp_min_age_min: z.number(), worktree_grace_min: z.number(), worktree_abandoned_days: z.number(), scratch_idle_days: z.number() }).partial().default({}),
  max_temp_per_run: count.default(2000),
  /** With the grace and `every_min`, merged work is gone within the hour: a low number here lets a backlog fill the disk. */
  max_worktrees_per_run: count.default(100),
  max_branches_per_run: count.default(50),
});
export type CleanSettings = z.output<typeof Clean>;

const RISKS = ['database', 'permissions', 'money', 'data_delete', 'custom'] as const;
export const JobSettings = z.object({
  /** Without it nothing is looked at. */
  janitor: Clean.optional(),
  github: z.object({
    nightly: z.object({ repo: github, workflow: file, branch: z.string().default('dev') }).optional(),
    /** The rest of it is the reader's. `merge`: Tiller merges there itself. */
    automerge: z.object({
      repo: github, base: z.string(), merge: z.boolean().default(false),
      /** With it, and `merge`, Tiller starts the write-time review itself. `command`: the Codex CLI. */
      review: z.strictObject({ command: z.string().min(1), model: z.string().optional(), at_once: count.default(2), max_minutes: count.default(45) }).optional(),
    }).optional(),
    /** By repository: what happens to a green pull request nobody merged. Without a rule: `ask`. */
    merge_rules: z.record(github, z.enum(['auto', 'ask'])).default({}),
  }).default({ merge_rules: {} }),
  /** Without `workflow` the rule only says what it would do; the test site is then deployed by somebody else. */
  /** `after`: a commit that production must run first; until then nothing is deployed to the test site. */
  deploy_test: z.strictObject({ workflow: file, ref: z.string(), after: z.string().regex(/^[0-9a-f]{40}$/).optional() }).optional(),
  release: z.object({
    repo: github.optional(),
    branch: z.string().default('main'),
    /** The switch for a real release. The passphrase is asked for as well. */
    live: z.boolean().default(false),
    /** With `live`: a batch that is all accepted and passed the nightly tests goes by itself, without the passphrase. */
    auto: z.boolean().default(false),
    /** A workflow of the product that puts the build `sha` back into production. With it, a release by itself that breaks is taken back. `inputs`: what the workflow asks for besides `sha`. */
    rollback: z.strictObject({ workflow: file, ref: z.string(), inputs: z.record(z.string(), z.string()).optional() }).optional(),
    /** Minutes production is watched after a release by itself. */
    watch_min: z.number().int().min(10).max(240).default(30),
    /** When production takes what its branch holds, each day (the deploy workflow's own schedule, REQ-649). The pages only say it. */
    production_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('03:00'),
    non_blocking: z.array(z.string()).default([]),
    backup_max_h: z.number().default(26),
    risk: z.array(z.object({ dimension: z.enum(RISKS), paths: z.array(z.string()), irreversible: z.boolean().optional(), accepts_reports: z.boolean().optional(), unknown_blocks: z.boolean().optional() })).default([]),
  }).default({ branch: 'main', live: false, auto: false, watch_min: 30, production_at: '03:00', non_blocking: [], backup_max_h: 26, risk: [] }),
});
export type JobSettings = z.output<typeof JobSettings>;
