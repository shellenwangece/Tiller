// The real parts, for main.ts. Tests put stand-ins in their place (front/testing/stand.ts).
import { upkeep } from '../../upkeep/src/index.ts';
import type { Makers } from './main.ts';
import { makeOutside } from './outside/index.ts';
import { makeState } from './state/part.ts';
import { makeWork } from './work/index.ts';

export const makers: Makers = { work: (o) => makeWork(o), state: (env) => makeState(env), outside: (env) => makeOutside(env, upkeep) };
