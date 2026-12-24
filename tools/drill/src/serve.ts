// The Tiller of a drill: the real main with the real parts, on a home of its own. Only its own agents really start. What
// would reach anything else (phone, coordinator, cleaning, deploys, its own update) is written down and not done.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { EFFECT_OWNER, type Doer, type EffectKind } from '../../../packages/factory/src/contract/ports.ts';
import { factoryOf } from '../../../packages/factory/src/front/home.ts';
import { start } from '../../../packages/factory/src/main.ts';
import { makers } from '../../../packages/factory/src/makers.ts';
import { makeWork } from '../../../packages/factory/src/work/index.ts';
import { processes } from '../../../packages/factory/src/work/testing/factory.ts';

const root = process.env.DRILL_ROOT as string;
const home = join(root, 'home');
const factory = factoryOf(home);
if (typeof factory === 'string') throw new Error(factory);

const running = await start({
  home, factory, port: Number(process.env.DRILL_PORT), version: 'drill', live: true,
  makers: {
    ...makers,
    work: (o) => {
      const w = makeWork({ ...o, rest_ms: 1000, ...(process.env.DRILL_UNITS === 'processes' ? { units: processes() } : {}) });
      const own = w.effects.register.bind(w.effects);
      const written = (kind: string): Doer => async (args) => {
        appendFileSync(join(root, 'effects.jsonl'), `${JSON.stringify({ kind, args })}\n`);
        return {};
      };
      own(Object.fromEntries((Object.keys(EFFECT_OWNER) as EffectKind[]).filter((k) => EFFECT_OWNER[k] !== 'work').map((k) => [k, written(k)])));
      w.effects.register = () => undefined;
      return w;
    },
  },
});
await running.ready;
console.log('ready');
process.once('SIGTERM', () => void running.close().then(() => process.exit(0)));
