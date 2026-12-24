// The faults of the bar. Each drill makes one real fault, says what must hold during it, and that all cards get through
// afterwards. `owner`: whose part it tries most.
import { type ChildProcess, spawn } from 'node:child_process';
import { statfsSync, truncateSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { Bench } from './bench.ts';

export type Drill = { what: string; small?: { mb: number }; run(b: Bench): Promise<void> };
const noAnswer = (e: unknown): { status: number; body: Record<string, unknown> } => ({ status: 0, body: { error: String(e) } });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const HOUR = 3_600_000;

/** A card whose builder has begun and waits for `go`. */
async function atWork(b: Bench, repo: 'tool' | 'web', title: string): Promise<string> {
  b.unplan('go');
  b.plan('hold', '');
  const card = await b.card(repo, title);
  await b.until(`${card} is at work`, () => b.leases(card).join() === `${card}.1 build open` && b.all(`SELECT 1 AS x FROM event WHERE ref = ? AND kind = 'effect' AND data ->> 'phase' = 'done'`, `${card}.1:start`).length === 1);
  return card;
}
const release = (b: Bench): void => {
  b.unplan('hold');
  b.plan('go', '');
};

/** GitHub says nothing about the content for a while, for whatever reason: all of it must look the same. */
async function silent(b: Bench, begin: () => Promise<void>): Promise<void> {
  const card = await atWork(b, 'web', 'ends while GitHub is silent');
  const red = await b.redPull('red and then repaired');
  await b.until('the red one is seen', () => b.state(red) === 'to_start');
  const starts = b.leases(red).length;
  await begin();
  await b.command('drive/ceiling', { workers: 4 });
  const states = (): string => [card, red].map((c) => b.state(c)).join();
  const before = states();
  release(b);
  await sleep(70_000);
  b.check('no state changed', states() === before, `${before} then ${states()}`);
  b.check('the end of the worker is not judged without an answer', b.leases(card).join() === `${card}.1 build open`, b.leases(card));
  b.check('nobody starts on a pull request that could not be read again', b.leases(red).length === starts, b.leases(red));
  b.check('no alert: not known is not bad', b.everLit().length === 0, b.everLit());
  const own = await b.card('tool', 'work without GitHub goes on');
  await b.until('a card without a remote gets through', () => b.state(own) === 'to_merge');
  b.checksOf(red, 'SUCCESS');
  await b.github(true);
  await b.until('the worker is handed over', () => b.leases(card)[0] === `${card}.1 build handed_over`, 240_000);
  await b.until('the repaired one waits for its merge, and nobody was started on it', () => b.state(red) === 'to_merge' && b.leases(red).length === starts, 90_000);
  await b.wellAgain([card, own]);
}

export const DRILLS: Record<string, Drill> = {
  main: {
    what: 'the main process is killed, with workers at work and in the middle of starts',
    run: async (b) => {
      const first = await atWork(b, 'tool', 'a worker outlives Tiller');
      const pid = b.pid;
      await b.kill();
      b.check('it is gone', !b.lives);
      release(b);
      await sleep(1500);
      await b.up();
      b.check('another process has the home', b.pid !== pid, b.pid);
      await b.until('the worker that ended meanwhile is handed over, and is the only one', () => b.leases(first)[0] === `${first}.1 build handed_over`);
      b.check('no second builder', b.leases(first).filter((l) => l.includes(' build ')).length === 1, b.leases(first));
      // killed again and again, at moments nobody chose: between a lease and its start, in a verdict, in a merge
      const cards = [first];
      for (let i = 0; i < 6; i++) {
        cards.push(await b.card(i % 2 ? 'web' : 'tool', `card ${i}`));
        for (const c of cards) if (b.state(c) === 'to_merge') b.merge(c);
        await sleep(150 + 370 * i);
        await b.kill();
        await b.up();
      }
      await b.wellAgain(cards);
      const bad = b.all(`SELECT card, attempt, how FROM lease WHERE how = 'nothing'`);
      b.check('a kill of Tiller is no failed try of a card', bad.length === 0, bad);
      const twice = b.all(`SELECT ref, count(*) AS n FROM event WHERE kind = 'effect' AND data ->> 'phase' = 'asked' GROUP BY ref HAVING n > 1`);
      b.check('no effect was asked twice', twice.length === 0, twice);
    },
  },
  reader: {
    what: 'the reading process is killed three times',
    run: async (b) => {
      const card = await atWork(b, 'web', 'a worker does not need the reader');
      const pid = b.pid;
      for (let i = 0; i < 3; i++) {
        let child = 0;
        await b.until('a reader runs', () => (child = b.children('outside/reader.ts')[0] ?? 0) > 0);
        if (child) process.kill(child, 'SIGKILL');
        await b.until('Tiller saw its end', () => b.all(`SELECT 1 AS x FROM event WHERE kind = 'self' AND ref = 'reader'`).length > i);
      }
      await b.until('the alert tiller-sick lights', () => b.alerts().includes('tiller-sick@daemon:reader'));
      await b.until('it rings the phone', () => b.effects().some((e) => e.kind === 'phone.push' && String(e.args.title).includes('tiller-sick')));
      b.check('no other alert', b.everLit().every((a) => a === 'tiller-sick@daemon:reader'), b.everLit());
      b.check('the main process is the same one', b.pid === pid && b.lives, b.pid);
      b.check('the worker was left alone', b.leases(card).join() === `${card}.1 build open`, b.leases(card));
      release(b);
      await b.wellAgain([card]);
    },
  },
  worker: {
    what: 'a worker is killed: once by chance, then every time',
    run: async (b) => {
      const kill = async (card: string, n: number): Promise<void> => {
        const pid = (): number => Number(b.unitPid(`tiller-${b.unit}-${card.toLowerCase()}-${n}-1`));
        await b.until(`worker ${n} of ${card} runs`, () => pid() > 0);
        if (pid() > 0) process.kill(pid(), 'SIGKILL');
        await b.until(`its end is seen (${n})`, () => b.leases(card)[n - 1] === `${card}.${n} build nothing`);
      };
      const once = await atWork(b, 'tool', 'killed once');
      await kill(once, 1);
      release(b);
      await b.until('the next one goes on', () => b.leases(once)[1] === `${once}.2 build handed_over`);
      const unlucky = await atWork(b, 'tool', 'killed every time');
      for (const n of [1, 2, 3]) await kill(unlucky, n);
      await b.until('the alert card-stuck lights', () => b.alerts().includes(`card-stuck@item:${unlucky}`));
      await sleep(3000);
      b.check('three tries, and no fourth', b.leases(unlucky).length === 3, b.leases(unlucky));
      b.check('no phone for that', b.effects().every((e) => e.kind !== 'phone.push'), b.effects());
      b.check('no other alert', b.everLit().length === 1, b.everLit());
      release(b);
      const r = await b.command('drive/reopen_item', { item: unlucky, reason: 'try again' });
      b.check('a person sends it on', r.status === 200, r);
      await b.wellAgain([once, unlucky]);
      await b.until('the alert goes out', () => b.alerts().length === 0);
    },
  },
  disk: {
    what: 'no space left on the disk of the home',
    small: { mb: 48 },
    run: async (b) => {
      const card = await atWork(b, 'tool', 'works while the disk is full');
      const before = b.count();
      const file = join(b.home, 'fill');
      const free = statfsSync(b.home);
      try {
        writeFileSync(file, Buffer.alloc(free.bavail * free.bsize + 1_000_000));
      } catch {
        /* that is the fault */
      }
      const left = statfsSync(b.home);
      b.check('the disk is full', left.bavail * left.bsize < 200_000, left.bavail * left.bsize);
      const r = await b.command('drive/new_item', { text: 'written on a full disk', done_when: 'x', intent: 'note', request: 'full', repo: 'tool' }, 20_000).catch(noAnswer);
      b.check('a command that is not on the disk is not called done', r.status !== 200 || r.body.code === 'in_doubt', r);
      const twice = await b.command('drive/new_item', { text: 'written on a full disk', done_when: 'x', intent: 'note', request: 'full', repo: 'tool' }, 20_000).catch(noAnswer);
      b.check('nor is the same command sent again, which stores nothing new', twice.status !== 200 || twice.body.code === 'in_doubt', twice);
      release(b);
      await sleep(20_000);
      b.check('the phone rings: the log is not written', b.effects().some((e) => e.kind === 'phone.push' && String(e.args.title).includes('tiller-sick')), b.effects());
      b.check('Tiller lives through it', b.lives, b.log().slice(-300));
      truncateSync(file, 0);
      b.check('nothing that was stored is lost', b.count() >= before, `${before} then ${b.count()}`);
      const again = await b.command('drive/new_item', { text: 'written on a full disk', done_when: 'work.txt holds a line', intent: 'dispatch', request: 'full', repo: 'tool' });
      b.check('the same command works afterwards', again.status === 200, again);
      const same = b.all(`SELECT DISTINCT card FROM field WHERE name = 'title' AND value LIKE 'written on a full%'`).map((x) => String(x.card));
      b.check('and made one card', same.length === 1, same);
      await b.wellAgain([card]);
    },
  },
  github: { what: 'GitHub is away', run: (b) => silent(b, () => b.github(false)) },
  budget: { what: 'the hourly limit of GitHub is used up', run: (b) => silent(b, async () => b.spent(75)) },
  clock: {
    what: 'the clock jumps an hour ahead, and back',
    run: async (b) => {
      const card = await atWork(b, 'tool', 'works while the clock jumps');
      const web = await b.card('web', 'waits for its worker');
      await b.until('both are at work', () => b.leases(web)[0] === `${web}.1 build open`);
      for (const [name, ahead] of [['an hour ahead', HOUR], ['back again', 0]] as const) {
        b.clock(ahead);
        await sleep(40_000);
        b.check(`${name}: nobody was stopped or doubled`, [card, web].every((c) => b.leases(c).join() === `${c}.1 build open`), [b.leases(card), b.leases(web)]);
        b.check(`${name}: no alert`, b.everLit().length === 0, b.everLit());
        const next = await b.card('tool', `card made ${name}`);
        await b.until(`${name}: a new card starts`, () => b.leases(next).length > 0, 30_000);
      }
      release(b);
      const all = b.all('SELECT card FROM card').map((c) => String(c.card));
      await b.wellAgain(all);
      const back = b.all(`SELECT a.seq FROM event a JOIN event b ON b.seq = a.seq + 1 WHERE a.src IS NULL AND b.src IS NULL AND a.kind IN ('lease', 'lease_end') AND b.kind IN ('lease', 'lease_end') AND b.at < a.at`);
      b.check('the order of the log never runs backwards', back.length === 0, back);
    },
  },
  lock: {
    what: 'another process holds the log for 25 seconds',
    run: async (b) => {
      const card = await atWork(b, 'tool', 'ends while the log is locked');
      const pid = b.pid;
      b.blind();
      const db = new DatabaseSync(join(b.home, 'factories', 'f1', 'log.db'));
      db.exec('BEGIN IMMEDIATE');
      release(b);
      const asked = b.command('drive/new_item', { text: 'sent while locked', done_when: 'work.txt holds a line', intent: 'dispatch', request: 'locked', repo: 'tool' }, 60_000).catch(noAnswer);
      await sleep(25_000);
      db.exec('ROLLBACK');
      db.close();
      const r = await asked;
      b.check('the same process goes on', b.pid === pid && b.lives, b.pid);
      const again = await b.command('drive/new_item', { text: 'sent while locked', done_when: 'work.txt holds a line', intent: 'dispatch', request: 'locked', repo: 'tool' });
      let made: string[] = [];
      await b.until('the card is in the file', () => (made = b.all(`SELECT DISTINCT card FROM field WHERE name = 'title' AND value = 'sent while locked'`).map((x) => String(x.card))).length > 0, 15_000);
      b.check('the command was done once, or refused and then done once', again.status === 200 && made.length === 1, [r, again, made]);
      b.check('it says that its log is not written, and nothing else', b.everLit().every((a) => a === 'tiller-sick@daemon:disk'), b.everLit());
      await b.wellAgain([card, ...made]);
    },
  },
  load: {
    what: 'load 40 for 45 seconds',
    run: async (b) => {
      const card = await atWork(b, 'web', 'works under load');
      const hogs: ChildProcess[] = [];
      try {
        for (let i = 0; i < 40; i++) hogs.push(spawn('timeout', ['45', 'sh', '-c', 'while :; do :; done'], { stdio: 'ignore' }));
        await sleep(15_000);
        release(b);
        const more = await b.card('tool', 'made under load');
        await sleep(28_000);
        b.check('nobody was stopped or doubled', [card, more].every((c) => b.leases(c).filter((l) => l.includes(' build ')).length === 1), [b.leases(card), b.leases(more)]);
        b.check('no alert', b.everLit().length === 0, b.everLit());
        await b.wellAgain([card, more]);
      } finally {
        for (const h of hogs) h.kill('SIGKILL');
      }
    },
  },
};
