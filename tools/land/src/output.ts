// What the output of a failed check says (REQ-429): which test or line failed, and whether it only ran out of time.
// Pure text reading. Knows vitest (`FAIL <test>` and the error under it, also behind the `<package> test:` prefix of a
// recursive pnpm run), the standalone specs (`FAIL <message>`) and any other tool by its first error line.

export type Failure = { kind: 'timeout' | 'broken'; what: string };

/** Messages of vitest, Playwright, Puppeteer, the wait helper of the tests and the network that mean "too slow", not "wrong". */
const TIMED_OUT = /\btime(?:d[ -])?out\b[^\n]{0,30}?\b\d+ ?ms\b|waited \d+ s for: |\bTimeoutError\b|Timeout calling "|\bETIMEDOUT\b/i;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** `packages/core test: <line>`: packages run side by side, so their lines come mixed. */
const PREFIX = /^((?:[\w@.-]+\/)+[\w@.-]+) [\w:-]+: ?(.*)$/;

export function readFailure(output: string): Failure {
  const by = new Map<string, string[]>();
  for (const raw of output.replace(ANSI, '').split(/\r?\n/)) {
    const m = PREFIX.exec(raw);
    const group = m?.[1] ?? '';
    (by.get(group) ?? by.set(group, []).get(group)!).push(m ? (m[2] as string) : raw);
  }
  const blocks: { what: string; timeout: boolean }[] = [];
  for (const [group, lines] of by) {
    // a spec says the timeout in its message; a vitest name (`file > test`) is only a name
    let open: { names: string[]; body: string[] } | undefined;
    const close = () => {
      if (open) blocks.push({ what: `${group ? `${group}: ` : ''}${open.names[0] as string}`, timeout: TIMED_OUT.test([...open.names.filter((n) => !n.includes(' > ')), ...open.body].join('\n')) });
      open = undefined;
    };
    for (const l of lines) {
      const fail = /^\s*FAIL\s+(\S.*)$/.exec(l);
      if (fail) {
        // several tests with one error are listed first, the error once under them
        if (open && open.body.some((x) => x.trim())) close();
        (open ??= { names: [], body: [] }).names.push((fail[1] as string).trim());
      } else if (/^\s*Test Files\s/.test(l)) close();
      else open?.body.push(l);
    }
    close();
  }
  const broken = blocks.find((b) => !b.timeout);
  const first = broken ?? blocks[0];
  if (first) return { kind: broken ? 'broken' : 'timeout', what: first.what.slice(0, 200) };
  const all = [...by.values()].flat().map((l) => l.trim()).filter((l) => l && !/ELIFECYCLE|ERR_PNPM_RECURSIVE/.test(l));
  const late = all.find((l) => TIMED_OUT.test(l));
  if (late) return { kind: 'timeout', what: late.slice(0, 200) };
  return { kind: 'broken', what: (all.find((l) => /^(?:\w*Error|error): /.test(l)) ?? all.find((l) => /\berror\b|Error:|\bERR_|✗|×/i.test(l) && !/\b0 errors?\b/.test(l)) ?? all[all.length - 1] ?? 'no output').slice(0, 200) };
}
