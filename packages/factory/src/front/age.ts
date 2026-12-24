// Is what is served and run older than the checkout? One hash over the contents of the source files; the build of the page
// leaves its own in dist/build.json. And the bar on the page that says so. Plain Node runs this file.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Age } from './wire.ts';

export const UI_INPUTS = ['packages/ui/src', 'packages/ui/index.html', 'packages/ui/vite.config.ts', 'packages/ui/phone-app.ts', 'packages/world/src', 'packages/world/assets', 'packages/protocol/src'];
const CODE_INPUTS = ['packages/factory/src', 'packages/upkeep/src', 'packages/protocol/src'];

export class SourceHash {
  private mark = '';
  private hash: string | undefined;
  private readonly root: string;
  private readonly inputs: string[];
  constructor(root: string, inputs: string[]) {
    this.root = root;
    this.inputs = inputs;
  }
  /** Undefined without sources. Contents are read again only when a size, a time or a file moved. */
  async read(): Promise<string | undefined> {
    const files: { path: string; mark: string }[] = [];
    const walk = async (p: string): Promise<void> => {
      const st = await stat(p).catch(() => undefined);
      if (st?.isDirectory()) {
        for (const n of (await readdir(p)).sort()) if (n !== 'node_modules' && n !== 'dist') await walk(join(p, n));
      } else if (st?.isFile() && !/\.test\.tsx?$/.test(p)) files.push({ path: p, mark: `${relative(this.root, p)}:${st.size}:${st.mtimeMs}:${st.ino}` });
    };
    for (const i of this.inputs) await walk(join(this.root, i));
    if (files.length === 0) return undefined;
    const mark = files.map((f) => f.mark).join('\n');
    if (mark === this.mark) return this.hash;
    const h = createHash('sha256');
    for (const f of files) {
      h.update(`${relative(this.root, f.path)}\0`);
      h.update(createHash('sha256').update(await readFile(f.path)).digest());
    }
    this.mark = mark;
    return (this.hash = h.digest('hex').slice(0, 16));
  }
}

/**
 * The commit of the checkout, read from git's own files: a landing moves it, after the files it brings are in place.
 * Undefined: not known.
 */
async function commitOf(root: string): Promise<string | undefined> {
  const text = (path: string): Promise<string | undefined> => readFile(path, 'utf8').then((t) => t.trim(), () => undefined);
  const dot = join(root, '.git');
  // a worktree has a file that names its folder, and that one names the folder of the repository
  const dir = resolve(root, (await text(dot))?.replace(/^gitdir: /, '') ?? dot);
  const head = await text(join(dir, 'HEAD'));
  if (!head?.startsWith('ref: ')) return head;
  const ref = head.slice(5);
  const common = resolve(dir, (await text(join(dir, 'commondir'))) ?? '.');
  return (await text(join(dir, ref))) ?? (await text(join(common, ref))) ?? (await text(join(common, 'packed-refs')))?.split('\n').find((l) => l.endsWith(` ${ref}`))?.split(' ')[0];
}

export class BuildWatch {
  age: { ui: Age; code: Age } = { ui: 'unknown', code: 'unknown' };
  /** The sources the page that is served was built from. */
  built: string | undefined;
  /** What this process runs. A new HTTP thread is told it: it did not see the process start. */
  started: string | undefined;
  private readonly ui: SourceHash;
  private readonly code: SourceHash;
  private readonly uiDir: string;
  private readonly root: string;
  private readonly service: boolean;
  /** The hashes of the last look at the sources, and the commit they were taken at. */
  private sources: { commit: string | undefined; ui: string | undefined; code: string | undefined } | undefined;
  /**
   * `service`: the installed one, which only ever takes what was landed: it reads the sources again after the commit moved.
   * In development, and where the commit is not known, they are looked at every time.
   */
  constructor(root: string, uiDir: string, started?: string, service = false) {
    this.root = root;
    this.service = service;
    this.started = started;
    this.uiDir = uiDir;
    this.ui = new SourceHash(root, UI_INPUTS);
    this.code = new SourceHash(root, CODE_INPUTS);
  }
  async look(): Promise<{ ui: Age; code: Age }> {
    const commit = this.service ? await commitOf(this.root) : undefined;
    if (commit === undefined || commit !== this.sources?.commit) {
      const [ui, code] = await Promise.all([this.ui.read(), this.code.read()]);
      this.sources = { commit, ui, code };
    }
    const { ui, code } = this.sources;
    const built = await readFile(join(this.uiDir, 'build.json'), 'utf8').then((t) => (JSON.parse(t) as { source?: unknown }).source).catch(() => undefined);
    this.started ??= code;
    this.built = typeof built === 'string' ? built : undefined;
    return (this.age = {
      ui: ui === undefined || !existsSync(join(this.uiDir, 'index.html')) ? 'unknown' : built === ui ? 'current' : 'stale',
      code: code === undefined ? 'unknown' : code === this.started ? 'current' : 'stale',
    });
  }
}

/** Data older than this is said on the page. */
const QUIET_MS = 30_000;
export const NOTICE_PATH = '/build-notice.js';
export const withNotice = (html: string): string => html.replace('</body>', `  <script src="${NOTICE_PATH}" defer></script>\n  </body>`);
/** A script of its own: the page it warns about is an old bundle. It loads itself again, so a page left open is told too. */
export function noticeJs(age: { ui: Age; code: Age }, silentMs: number, notes: (string | undefined)[] = [], build = ''): string {
  const s = Math.round(silentMs / 1000);
  const lines = [
    ...(age.ui === 'stale' ? [{ zh: '页面是旧版本：重新构建界面（pnpm build）', en: 'Old page: rebuild the UI (pnpm build)' }] : []),
    ...(age.code === 'stale' ? [{ zh: '守护进程是旧代码：重启 tiller', en: 'Daemon runs old code: restart tiller' }] : []),
    ...notes.flatMap((n) => (n ? [{ zh: n, en: n }] : [])),
    ...(silentMs >= QUIET_MS ? [{ zh: `后台忙，数据停在 ${s} 秒前`, en: `Daemon busy: data is ${s} s old` }] : []),
  ];
  return `(() => {
  // another page was put in place since this one was loaded: load it, unless something typed would be lost
  const build = ${JSON.stringify(build)};
  if (globalThis.tillerBuild && build && build !== globalThis.tillerBuild && ![...document.querySelectorAll('textarea,input:not([type]),input[type=text]')].some((e) => e.value)) return location.reload();
  globalThis.tillerBuild ||= build;
  const lines = ${JSON.stringify(lines)};
  const lang = new URLSearchParams(location.search).get('lang') || localStorage.getItem('tiller.lang') || 'zh';
  let bar = document.getElementById('build-notice');
  if (!lines.length) bar && bar.remove();
  else {
    if (!bar) {
      bar = Object.assign(document.createElement('div'), { id: 'build-notice' });
      bar.setAttribute('role', 'status');
      bar.style.cssText = 'position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:2147483000;padding:8px 14px;border-radius:8px;background:var(--amber,#f2c94c);color:var(--ink-dark,#1c2233);font:600 14px/20px Geist,system-ui,sans-serif;pointer-events:none';
      document.body.append(bar);
    }
    bar.textContent = lines.map((l) => (lang === 'en' ? l.en : l.zh)).join(' · ');
  }
  if (document.currentScript) document.currentScript.remove();
  globalThis.tillerNotice ||= setInterval(() => document.body.append(Object.assign(document.createElement('script'), { src: '${NOTICE_PATH}?t=' + Date.now() })), 3000);
})();
`;
}
export const staleLine = (age: { ui: Age; code: Age }): string | undefined => (age.ui === 'stale' ? '页面是旧版本 · Old page' : age.code === 'stale' ? '守护进程是旧代码 · Old daemon code' : undefined);
