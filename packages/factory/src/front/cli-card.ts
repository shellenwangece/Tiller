// `tiller card` and `tiller goal`: they read the words, and the running Tiller does it by the page's own rules. No command
// here sets a state: that follows from what happened. Plain Node runs this file.
import { readFileSync } from 'node:fs';
import { command, only, Usage, type Call, type Opt } from './cli-words.ts';

const FIELDS = ['verify', 'verify-file', 'priority', 'goal', 'labels', 'depends-on', 'depends-why', 'deploy', 'repo', 'hold', 'model'];
const ACTIONS: Record<string, { name: string; opts: string[] }> = {
  retry: { name: 'retry_item', opts: [] }, new: { name: 'new_item', opts: ['text', 'text-file', ...FIELDS] }, change: { name: 'edit_item', opts: FIELDS }, drop: { name: 'drop_item', opts: ['reason', 'reason-file'] }, reopen: { name: 'reopen_item', opts: ['reason', 'reason-file'] },
  ask: { name: 'ask_user', opts: ['question', 'question-file', 'options', 'then', 'kind', 'not-decided'] }, answer: { name: 'record_answer', opts: ['text', 'text-file', 'go-on'] }, withdraw: { name: 'withdraw_question', opts: [] }, tell: { name: 'follow_up', opts: ['text', 'text-file'] },
};
export type Stdin = () => Uint8Array;

/** A text as given: the words after `--name`, or the whole of a file or stdin, byte for byte. */
export function textOf(opt: Opt, name: string, stdin: Stdin): string | undefined {
  const file = opt[`${name}-file`];
  const said = opt[name];
  if (file === undefined && said === undefined) return undefined;
  if (file !== undefined && said !== undefined) throw new Usage(`give --${name} or --${name}-file, not both`);
  if (said === true) throw new Usage(`--${name} needs a text; one that begins with -- goes in as --${name}='...' or --${name}-file FILE`);
  if (said !== undefined) return said;
  if (file === true || file === '') throw new Usage(`--${name}-file needs a file, or - for stdin`);
  let bytes: Uint8Array;
  try {
    bytes = file === '-' ? stdin() : readFileSync(file as string);
  } catch (e) {
    throw new Usage(`--${name}-file ${String(file)}: ${(e as Error).message}`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Usage(`--${name}-file ${String(file)}: not UTF-8 text; save it as UTF-8`);
  }
}

function bodyOf(action: string, item: string | undefined, opt: Opt, stdin: Stdin): Record<string, unknown> {
  const need = (name: string, what: string): string => {
    const t = textOf(opt, name, stdin);
    if (!t?.trim()) throw new Usage(what);
    return t;
  };
  const word = (name: string): string | undefined => {
    if (opt[name] === true) throw new Usage(`--${name} needs a value${{ priority: ': P0, P1, P2 or P3', options: ": 'A|B'", then: ": 'go|drop', one for each choice", repo: ': a repository name of settings.json', hold: ": 'why no builder may start', or none to release it" }[name] ?? `; '' empties it`}`);
    return opt[name] as string | undefined;
  };
  const list = (name: string): string[] | undefined => word(name)?.split(/[,，\s]+/).filter(Boolean);
  switch (action) {
    case 'drop':
    case 'reopen':
      return { item, reason: need('reason', `card ${action} needs --reason TEXT`) };
    case 'retry':
    case 'withdraw':
      return { item };
    case 'tell':
      return { item, message: need('text', "card tell needs --text 'what its worker must know'") };
    case 'answer':
      if (opt['go-on'] !== undefined && opt['go-on'] !== true) throw new Usage('--go-on takes no value: put it last');
      return { item, text: need('text', "card answer needs --text 'what the user said', in their words"), ...(opt['go-on'] ? { go_on: true } : {}) };
    case 'ask': {
      const options = word('options')?.split(/[|\n]/).map((s) => s.trim()).filter(Boolean);
      const why = word('not-decided');
      const then = word('then')?.split(/[|\n]/).map((s) => s.trim());
      return { item, question: need('question', "card ask needs --question 'one question, in plain words'"), ...(options ? { options } : {}), ...(then ? { then } : {}),...(word('kind') === 'accept' ? { kind: 'accept' } : {}), ...(why ? { not_decided: why } : {}) };
    }
  }
  const verify = textOf(opt, 'verify', stdin);
  const fields = Object.fromEntries(Object.entries({ priority: word('priority'), goal: word('goal'), labels: list('labels'), depends_on: list('depends-on'), deploy: word('deploy'), repo: word('repo'), hold: word('hold'), model: word('model'), depends_why: word('depends-why') }).filter(([, v]) => v !== undefined));
  if (action === 'change') {
    const body = { ...fields, ...(verify === undefined ? {} : { acceptance: verify }) };
    if (!Object.keys(body).length) throw new Usage(`nothing to change: give ${FIELDS.map((x) => `--${x}`).join(', ')}`);
    return { item, ...body };
  }
  const text = need('text', "card new needs --text 'what to do' (its first line is the title)");
  if (!verify?.trim()) throw new Usage("card new needs --verify 'what must hold when it is done', one clause per line or ;");
  return { ...fields, text, done_when: verify, intent: 'dispatch' };
}

const NEXT: Record<string, string> = { queued: 'the dispatcher starts it when a slot is free', observe: 'nothing starts it: the factory only observes', shadow: 'nothing starts it: the factory is in shadow' };

export async function cmdCard(c: Call, stdin: Stdin = () => readFileSync(0)): Promise<number> {
  const [action = '', ...rest] = c.pos;
  const a = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!a) throw new Usage('usage: tiller card new|change|drop|reopen|ask|answer|withdraw|tell ... (tiller help card)');
  const odd = only(c.opt, a.opts);
  if (odd && /^(state|status|stage|now|done)$/.test(odd)) throw new Usage(`--${odd}: no command sets a state, it follows from what happened. A done card goes back with: tiller card reopen ITEM --reason TEXT`);
  if (odd && action === 'change' && /^(text|title)/.test(odd)) throw new Usage(`--${odd}: the text of a card stays as it was written. Say what must hold with --verify, or make a new card: tiller card new`);
  if (odd) throw new Usage(`--${odd} is not an option of card ${action}: ${a.opts.length ? `use ${a.opts.map((x) => `--${x}`).join(', ')}` : 'it takes none'}`);
  const item = action === 'new' ? undefined : rest.shift();
  if (rest.length) throw new Usage(`what is "${rest[0]}"? Put a text with spaces in quotes${action === 'new' ? ": --text '...' --verify '...'" : `, and name one card: tiller card ${action} ITEM`}`);
  // a session Tiller started has a `tiller` that knows only `verify`; this is for one that calls the whole program
  if (c.opt.hold !== undefined && process.env.TILLER_ATTEMPT) throw new Usage('--hold: a worker does not put a card on hold or release it. Say in your last message what should happen');
  if (action !== 'new' && !item) throw new Usage(`which card? Write its key as the page shows it: tiller card ${action} ITEM`);
  if (Object.keys(c.opt).filter((k) => k.endsWith('-file') && c.opt[k] === '-').length > 1) throw new Usage('stdin (-) can be read once: put the other text in a file');
  const r = await command(c, `drive/${a.name}`, bodyOf(action, item, c.opt, stdin));
  const s = r.script as { by_script: boolean; why?: string } | undefined;
  const checks = !s ? '' : s.by_script ? '\nverified by a script once it is merged and deployed: no verifier' : `\nneeds a verifier: ${String(s.why)}`;
  const worker = r.worker as { stopped: boolean; why: string } | undefined;
  const changed = (r.changed ?? []) as string[];
  const said: Record<string, () => string> = {
    new: () => `${String(r.item)} created: ${String(r.title)}\n${NEXT[String(r.dispatch)] ?? ''}`.trimEnd() + checks,
    change: () => (changed.length ? `${item} changed: ${changed.join(', ')}${checks}` : `${item}: already so, nothing changed`),
    reopen: () => `${item} reopened: round ${String(r.round)}`,
    ask: () => (r.asked === 'same' ? `${item}: this question is open already` : `${item} ${r.asked === 'new' ? 'asks the user' : 'asks the user with the new words'}; the answer comes to the inbox`),
    answer: () => `${item}: the answer is written down, as said in chat${r.settled ? '; the card goes on' : `. Nothing starts on it until you settle it: tiller inbox done ${String(r.row)} --note ..`}`,
    retry: () => `${item}: retried, its runs are counted anew`,
    withdraw: () => `${item}: the question is taken back`,
    tell: () => `${item}: its worker gets this when its turn ends`,
    drop: () => `${item} dropped${!worker ? '' : worker.stopped ? ', its worker is told to stop' : `; its worker still runs (${worker.why})`}`,
  };
  c.log((said[action] as () => string)());
  return 0;
}

export async function cmdGoal(c: Call): Promise<number> {
  const [action, ...keys] = c.pos;
  const { title, 'done-when': doneWhen, first } = c.opt;
  if (action === 'order' && keys.length && !only(c.opt, [])) {
    const r = await command(c, 'drive/goal_first', { goals: keys });
    return (c.log(`order changed: ${String(r.changed)} goal(s) have a new place`), 0);
  }
  if (action === 'drop' && keys.length && !only(c.opt, [])) {
    for (const goal of keys) await command(c, 'drive/goal_drop', { goal });
    return (c.log(`${keys.join(', ')} dropped`), 0);
  }
  if (action === 'change' && keys.length === 1 && !only(c.opt, ['done-when']) && typeof doneWhen === 'string' && doneWhen.trim()) {
    await command(c, 'drive/goal_change', { goal: keys[0], done_when: doneWhen });
    return (c.log(`${keys[0]} changed: done-when`), 0);
  }
  if (action === 'group' && keys.length && !only(c.opt, ['name']) && typeof c.opt.name === 'string') {
    for (const goal of keys) await command(c, 'drive/goal_group', { goal, group: c.opt.name });
    return (c.log(`${keys.length} goal(s) ${c.opt.name.trim() ? `in the group ${c.opt.name.trim()}` : 'out of their group'}`), 0);
  }
  if (action !== 'new' || keys.length || only(c.opt, ['title', 'done-when', 'first']) || typeof title !== 'string' || !title.trim() || typeof doneWhen !== 'string' || !doneWhen.trim() || (first !== undefined && first !== true)) {
    throw new Usage('usage: tiller goal new --title TEXT --done-when TEXT [--first]   |   tiller goal order G-1 G-2 ...');
  }
  const r = await command(c, 'drive/goal_new', { title, done_when: doneWhen, first: first === true });
  return (c.log(`${String(r.goal)} created: ${title.trim()}`), 0);
}
