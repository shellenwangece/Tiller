// pnpm replay <copy of a log.db> [steps] [--changes]
// Exit code 1: the rules and the reference model differ, the table of cards missed a move, or two replays are not the same.
import { recorded } from './log.ts';
import { replay } from './replay.ts';

const args = process.argv.slice(2);
const [file, steps] = args.filter((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: pnpm replay <copy of a log.db> [steps] [--changes]');
  process.exit(2);
}
const rows = recorded(file);
const o = steps ? { steps: Number(steps) } : {};
const [first, second] = [replay(rows, o), replay(rows, o)];
if (args.includes('--changes')) for (const c of first.changes) console.log(`${c.by}\t${c.card}\t${c.from || '-'} -> ${c.to}`);
for (const d of first.differences.slice(0, 20)) console.log(`differs by event ${d.by}: ${JSON.stringify(d)}`);
for (const w of first.unnoticed.slice(0, 20)) console.log(`unnoticed: ${JSON.stringify(w)}`);
const same = first.digest === second.digest;
console.log(`${first.events} events, ${first.cards.length} cards, ${first.changes.length} state changes, ${first.differences.length} cards differ from the reference, ${first.unnoticed.length} moves unnoticed`);
console.log(`digest ${first.digest}; second replay ${same ? 'the same' : second.digest}`);
process.exit(first.differences.length || first.unnoticed.length || !same ? 1 : 0);
