import { land } from './land.ts';

const args = process.argv.slice(2).filter((a) => a !== '--');
if (args.length !== 1 || args[0]?.startsWith('-') || !args[0]) {
  console.error('usage: pnpm land <branch>   (docs/landing.md)');
  process.exit(2);
}
process.exit(await land(args[0], (line) => console.log(`land: ${line}`)));
