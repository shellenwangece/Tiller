// What each function of Tiller may cost (REQ-594): every source file belongs to one function, by its path; the first pattern that
// fits wins. `was` is the count at 3d9d25f, `budget` the ceiling at the end of the rework. A ceiling is not a target to fill.
export type Fn = { name: string; files: RegExp; was: number; budget: number };

export const FUNCTIONS: Fn[] = [
  { name: 'old board: import, shadow, takeover', files: /legacy|shadow|handover|takeover|old-wait|replay-wakes|live-home/, was: 3823, budget: 100 },
  { name: 'self-check of the page (accuracy)', files: /accuracy|Accuracy|check\/check/, was: 1310, budget: 150 },
  { name: 'replay of a day, demo', files: /\/replay|model\/world|demo|Demo|sim/, was: 802, budget: 300 },
  { name: 'phone page', files: /readonly/, was: 2666, budget: 900 },
  { name: 'factory drawing, trucks, rocket', files: /packages\/world|yard|rail\/|factory\/Drawer/, was: 4368, budget: 2700 },
  { name: 'release gate, rocket launch', files: /release|passphrase|Release/, was: 1617, budget: 950 },
  { name: 'nightly tests into cards', files: /e2e|nightly|morning/, was: 789, budget: 400 },
  { name: 'cleaning', files: /janitor|leftover|remove-tree|open-files/, was: 1864, budget: 800 },
  { name: 'landing check, self-update', files: /main-check|self-update|build-age|source-hash|model-run|baseline/, was: 1376, budget: 500 },
  { name: 'login, browsers, rights', files: /auth\.|front\/door|sign-in|login|rights|grant|consent|session-file|own-path|open-browser/, was: 784, budget: 450 },
  { name: 'chat with the coordinator, waking him', files: /talk|coordinator|stopgate|stop-gate|inbox|reply|Wakes|commands\/ack|briefs\/wake/, was: 2042, budget: 850 },
  { name: 'alerts, phone push', files: /alerts|audit|patrol|worker-probe|heartbeat|notify|self-watch/, was: 2497, budget: 800 },
  { name: 'questions to you, waits', files: /decisions|waits|wait|question|close_gap|acceptance\.ts|Answer|person-fact/, was: 2628, budget: 850 },
  { name: 'verify', files: /accept|verify|Accepted|clause-check|caller|evidence/, was: 1537, budget: 500 },
  { name: 'goals', files: /goals/, was: 583, budget: 350 },
  { name: 'AI use, quota, cost', files: /cost|quota|usage|tokens|ledger|efficiency|metrics|adapters\/s\/codex|opencode/, was: 2058, budget: 750 },
  { name: 'watching GitHub, sites, services, machines', files: /gateway|probes|services|machines|node\/|github|Services|readout|health|automerge|route-cli|adapters\/s\/git\//, was: 4813, budget: 1600 },
  { name: 'which work belongs to which card', files: /linking|link|crew|agent-hook|claude-code\/(observer|transcript|hooks|index)|inlets|sessions|agents/, was: 3066, budget: 250 },
  { name: 'dispatch and workers', files: /dispatch|drive|attempt|leases|briefs|effects|executors|egress|patterns|risk|worktree|prepare|skills|Patterns/, was: 6064, budget: 1700 },
  { name: 'card page, new card, search, lists, reports', files: /ticket|Ticket|newwork|search|lists|report|edit|fields|card-cli|status|where|adapters.tsx/, was: 2046, budget: 950 },
  { name: 'cards, states, lines', files: /rules|projections|engine|templates|cockpit|scheduler|route/, was: 4309, budget: 900 },
  { name: 'store and history of facts', files: /storage|protocol/, was: 2405, budget: 500 },
  { name: 'dials, main page, words, styles', files: /^ui/, was: 4784, budget: 1850 },
  { name: 'server, stream, commands', files: /daemon|core\/s\/index|adapters/, was: 4689, budget: 1300 },
  { name: 'shared small things', files: /./, was: 40, budget: 0 },
];

/** A source file that counts: no test, no fixture. */
export const counts = (file: string): boolean => /^packages\/.*\/src\/.*\.(ts|tsx|css|sh|js|mjs)$/.test(file) && !/test\.|spec|fixture|contract-tests/.test(file);

/** The function of a file. The drawing goes by its whole path; the others by the part after `packages/`. */
export function functionOf(file: string): Fn {
  const short = file.includes('world') ? file : file.replace('packages/', '').replace('/src/', '/s/');
  return FUNCTIONS.find((f) => f.files.test(short)) as Fn;
}

export type Size = { files: number; lines: number; chars: number };
export function sizes(files: { path: string; text: string }[]): Map<string, Size> {
  const out = new Map<string, Size>(FUNCTIONS.map((f) => [f.name, { files: 0, lines: 0, chars: 0 }]));
  for (const f of files.filter((x) => counts(x.path))) {
    const s = out.get(functionOf(f.path).name) as Size;
    s.files++;
    s.lines += f.text.split('\n').length - (f.text.endsWith('\n') || f.text === '' ? 1 : 0);
    s.chars += f.text.length;
  }
  return out;
}
