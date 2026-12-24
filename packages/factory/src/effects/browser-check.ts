// Does the browser that a repository's checks need start for a worker? Two workers once found out by themselves, after the
// whole gate, that Chromium lacked a library. It is started once, headless, with the repository's own Playwright.
import type { Run } from './run.ts';

/** Only these say "it cannot start here". A slow machine, or a repository without Playwright, says nothing. */
const CANNOT = /error while loading shared libraries|Host system is missing dependencies|Executable doesn't exist/;
const SCRIPT = `const r=require('module').createRequire(process.cwd()+'/package.json');let p;for(const n of ['playwright','@playwright/test','playwright-core']){try{p=r(n);break}catch{}}
if(!p)process.exit(0);p.chromium.launch().then(b=>b.close()).then(()=>process.exit(0),e=>{console.error(String(e&&e.message||e));process.exit(1)})`;

/** What stops it, in one line, the same words each time (without the process number); '' when it starts or nothing can be said. */
export async function browserProblem(run: Run, cwd: string, env: Record<string, string>): Promise<string> {
  const r = await run('env', ['node', '-e', SCRIPT], { cwd, env, limit_ms: 60_000 });
  return r.exit === 0 ? '' : (r.err.split('\n').find((l) => CANNOT.test(l))?.replace(/^\s*\[pid=\d+\]\S*\s*/, '').trim().slice(0, 200) ?? '');
}
