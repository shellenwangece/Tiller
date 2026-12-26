// What git says about the commits of a release. A commit never changes, so each answer is asked for once.
import { git, type Run } from '../../../factory/src/effects/run.ts';

/** `side`: the commits that came in by this merge. `empty`: a merge that changes nothing. */
export type Commit = { sha: string; title: string; items: string[]; empty: boolean; side: string[] };
export type Range = { ok: true; commits: Commit[]; files: string[]; tree: string } | { ok: false; why: 'history_unknown' | 'base_not_in_candidate' };

const FETCH_MS = 5 * 60_000;
/** A line of code that deletes data, or marks it deleted. A false alarm costs one click, a miss costs the data. */
const DELETES = [
  /\.\s*delete(Many)?\s*(<[^>]*>)?\(|\b(deleteMany|softDelete\w*|soft_delete\w*)\s*\(/,
  /\b(deletedAt|deleted_at)\s*[:=](?!=)(?!\s*(null|true|false|undefined|Date\b\s*[|;,?]|string\b|z\.|\{|['"](asc|desc)))|\bisDeleted\s*:\s*true/,
  /\b(delete\s+from|truncate\s+table|drop\s+(table|column))\b/i,
];
/** Not code that runs in production. */
const NOT_CODE = ['**/*.md', '**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/*-lock.*'].map((g) => `:(exclude,glob)${g}`);
/** `run` keeps only the end of a longer output. */
const KEPT = 4 * 1024 * 1024;

export class History {
  private readonly ranges = new Map<string, Range>();
  private readonly holds = new Map<string, boolean>();
  private fetched = 0;
  private readonly deleting = new Map<string, boolean>();
  constructor(private readonly run: Run, private readonly path: () => string) {}

  private git(...args: string[]): Promise<string> {
    return git(this.run, this.path(), ...args);
  }
  private async known(sha: string): Promise<boolean> {
    const has = async (): Promise<boolean> => (await this.run('git', ['-C', this.path(), 'cat-file', '-e', `${sha}^{commit}`])).exit === 0;
    if (await has()) return true;
    // one that nobody has any more must not mean a fetch at every look
    if (Date.now() - this.fetched < FETCH_MS) return false;
    this.fetched = Date.now();
    await this.run('git', ['-C', this.path(), 'fetch', '--quiet', '--no-tags', 'origin']);
    return has();
  }

  /** `of` is in the history of `sha`. Undefined: git cannot say, and it is asked again. */
  async has(sha: string, of: string): Promise<boolean | undefined> {
    if (sha === of) return true;
    const key = `${sha} ${of}`;
    const had = this.holds.get(key);
    if (had !== undefined) return had;
    if (!(await this.known(sha)) || !(await this.known(of))) return undefined;
    const { exit } = await this.run('git', ['-C', this.path(), 'merge-base', '--is-ancestor', of, sha]);
    if (exit > 1) return undefined;
    this.holds.set(key, exit === 0);
    return exit === 0;
  }
  /** The same without waiting, for a view; undefined until `has` was asked. */
  seen(sha: string, of: string): boolean | undefined {
    return sha === of ? true : this.holds.get(`${sha} ${of}`);
  }

  /** What `range` said before; for a view. */
  told(base: string, candidate: string): Range | undefined {
    return this.ranges.get(`${base} ${candidate}`);
  }
  /** Everything `candidate` brings that production, at `base`, does not have. */
  async range(base: string, candidate: string): Promise<Range> {
    const key = `${base} ${candidate}`;
    const had = this.ranges.get(key);
    if (had) return had;
    if (!(await this.known(base)) || !(await this.known(candidate))) return { ok: false, why: 'history_unknown' };
    const r = await this.read(base, candidate);
    if (this.ranges.size > 200) this.ranges.clear();
    this.ranges.set(key, r);
    return r;
  }

  /** `candidate` adds a line that deletes data, whatever its file is called. What is too long to read counts as one. */
  async deletes(base: string, candidate: string): Promise<boolean> {
    const key = `${base} ${candidate}`;
    const had = this.deleting.get(key);
    if (had !== undefined) return had;
    const { exit, out, err } = await this.run('git', ['-C', this.path(), 'diff', '-U0', '--no-renames', '--no-ext-diff', '--no-textconv', base, candidate, '--', '.', ...NOT_CODE]);
    if (exit !== 0) throw new Error(`git diff ended with ${exit}: ${err.trim().slice(-400)}`);
    const found = out.length >= KEPT || out.split('\n').some((l) => l.startsWith('+') && !l.startsWith('+++ ') && DELETES.some((d) => d.test(l)));
    this.deleting.set(key, found);
    return found;
  }

  private async read(base: string, candidate: string): Promise<Range> {
    // a build from before what production runs brings nothing
    if (await this.has(base, candidate)) return { ok: true, commits: [], files: [], tree: '' };
    if (!(await this.inside(base, candidate))) return { ok: false, why: 'base_not_in_candidate' };
    const text = await this.git('log', '--topo-order', '--format=%x01%H%x00%P%x00%s%x00%(trailers:key=Item,valueonly,separator=%x2C)', `${base}..${candidate}`);
    const commits: Commit[] = [];
    for (const row of text.split('\u0001').filter(Boolean)) {
      const [sha = '', parents = '', title = '', items = ''] = row.trimEnd().split('\0');
      const first = parents.split(' ')[0] as string;
      const merge = parents.includes(' ');
      const empty = merge && (await this.run('git', ['-C', this.path(), 'diff', '--quiet', first, sha])).exit === 0;
      commits.push({ sha, title, items: items.split(',').map((i) => i.trim()).filter(Boolean), empty, side: merge ? (await this.git('rev-list', `${first}..${sha}`)).split('\n').filter((c) => c && c !== sha) : [] });
    }
    const files = (await this.git('diff', '--name-only', '--no-renames', '-z', base, candidate)).split('\0').filter(Boolean);
    return { ok: true, commits, files, tree: await this.git('rev-parse', `${candidate}^{tree}`) };
  }

  /**
   * The candidate holds what production runs: it is in its history, or what it lacks are only merges that bring nothing new, as
   * a release into its own branch does. Anything else is a change that only production has.
   */
  private async inside(base: string, candidate: string): Promise<boolean> {
    if (await this.has(candidate, base)) return true;
    const more = (await this.git('log', '--format=%T %P', `${candidate}..${base}`)).split('\n').filter(Boolean);
    for (const line of more) {
      const [tree, ...parents] = line.split(' ');
      if (parents.length < 2) return false;
      const same = await Promise.all(parents.map(async (p) => (await this.has(candidate, p)) === true && (await this.git('rev-parse', `${p}^{tree}`)) === tree));
      if (!same.some(Boolean)) return false;
    }
    return true;
  }
}
