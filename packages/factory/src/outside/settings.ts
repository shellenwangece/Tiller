// The settings of this part, `outside` in settings.json. Names of secrets only; the names are those of the old sources.json.
import { z } from 'zod';
import type { Settings } from '../contract/ports.ts';

const s = z.string();
const from = { env_file: s.optional() };
const Service = z.strictObject({
  id: s, kind: z.enum(['deepseek', 'deepinfra', 'twilio', 'resend', 'b2', 'healthchecks', 'uptimerobot']), label: s.optional(), ...from,
  vars: z.record(s, s), quota_limit: z.number().optional(), every_min: z.number().positive().optional(),
});
const Machine = z.union([
  z.strictObject({ name: s.regex(/^[\w.-]{1,64}$/), kind: z.enum(['linux', 'windows']), host: s, user: s, key: s }),
  /** It reports itself: the text of its pings to Healthchecks. */
  z.strictObject({ name: s.regex(/^[\w.-]{1,64}$/), kind: z.literal('report'), check: z.uuid() }),
]);
export const HOLD_LABELS = ['hold', 'needs-review'];
export const OutsideSettings = z.object({
  /** 2: asks half as often. For the time beside the old Tiller, which uses the same login. */
  slower: z.number().min(1).default(1),
  github: z.strictObject({
    repos: z.array(s).default([]),
    /** `merge`: Tiller merges there itself; without it, it only says why a pull request is held. */
    automerge: z.strictObject({ repo: s, base: s, merge: z.boolean().optional(), check: s,review_logins: z.array(s), hold_labels: z.array(s).default(HOLD_LABELS), /** Read by jobs/settings.ts. */ review: z.record(s, z.unknown()).optional() }).optional(),
    /** The jobs': what happens to green pull requests of the other repositories (`jobs/merge-others.ts`). */
    merge_rules: z.record(s, z.enum(['auto', 'ask'])).optional(),
    nightly: z.record(s, z.unknown()).optional(),
    rate_ms: z.number().optional(),
  }).default({ repos: [] }),
  probes: z.array(z.strictObject({ env: s, url: z.url(), role: z.enum(['production', 'staging', 'other']).default('other'), label: s.optional(), monitor: s.optional(), backup: s.optional() })).default([]),
  /** Hosts whose certificate is watched. Default: those of the probes. */
  certs: z.array(s).optional(),
  /** The check in Healthchecks that a backup pings, and what it saves. */
  backups: z.record(s, s).default({}),
  services: z.array(Service).default([]),
  eas: z.strictObject({ app_id: s, repo: s.default('acme/webapp-mobile'), ...from }).optional(),
  machines: z.array(Machine).default([]),
  agents: z.object({ claude_code: z.boolean().default(true), codex: z.boolean().default(true), opencode: z.boolean().default(true), cwd_prefixes: z.array(s).default([]), claude_quota_file: s.default('~/.claude/agent-policy/claude-usage.json'), ask_quota: z.boolean().default(true), /** The `codex` program, where the service's PATH does not have it. */ codex_command: s.default('codex') })
    .default({ claude_code: true, codex: true, opencode: true, cwd_prefixes: [], claude_quota_file: '~/.claude/agent-policy/claude-usage.json', ask_quota: true, codex_command: 'codex' }),
  monthly_cap_usd: z.number().positive().optional(),
  /** The user unit that pushes the phone page; on a machine without it nothing is read. */
  phone_push: s.optional(),
});
export type OutsideSettings = z.output<typeof OutsideSettings>;
export type ServiceSettings = OutsideSettings['services'][number];
export type MachineSettings = OutsideSettings['machines'][number];

/** What the reading process gets on its first line of input. */
export type Start = { settings: OutsideSettings; repos: Settings['repos']; home: string; machine: string; usage_since: string; pulls_since: Record<string, string>; /** `work.worktrees_dir`: its disk is read with the others. */ worktrees_dir?: string };
