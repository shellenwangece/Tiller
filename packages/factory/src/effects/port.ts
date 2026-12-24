import type { Doer, EffectKind, EffectResult, Effects, Log } from '../contract/ports.ts';
import type { Stored } from '../contract/events.ts';

/** The only way out of Tiller. What is asked is stored before it is done, so after a crash nothing is done a second time. */
export class EffectPort implements Effects {
  private readonly running = new Map<string, Promise<EffectResult>>();
  private readonly doers = new Map<EffectKind, Doer>();

  constructor(private readonly log: Log, readonly mode: 'live' | 'withheld') {}

  register(doers: Partial<Record<EffectKind, Doer>>): void {
    for (const [kind, doer] of Object.entries(doers)) this.doers.set(kind as EffectKind, doer);
  }

  ask(kind: EffectKind, id: string, args: Record<string, unknown>, card = ''): Promise<EffectResult> {
    const going = this.running.get(id);
    if (going) return going;
    const store = (phase: 'asked' | EffectResult['phase'], result: Record<string, unknown> = {}): void =>
      void this.log.append({ kind: 'effect', card, ref: id, data: { kind, phase, args: phase === 'asked' || phase === 'withheld' ? args : {}, result } });
    const last = this.log.events('effect', { ref: id }).at(-1) as Stored<'effect'> | undefined;
    if (last && last.data.phase !== 'asked') return Promise.resolve({ id, phase: last.data.phase, result: last.data.result });
    const ended = (phase: EffectResult['phase'], result: Record<string, unknown>): EffectResult => {
      store(phase, result);
      return { id, phase, result };
    };
    // asked by a Tiller that ended before it saw the result: nobody knows how far it came
    if (last) return Promise.resolve(ended('failed', { error: 'Tiller ended while this was being done' }));
    if (this.mode === 'withheld') return Promise.resolve(ended('withheld', {}));
    store('asked');
    const work = (async (): Promise<EffectResult> => {
      try {
        const doer = this.doers.get(kind);
        if (!doer) throw new Error(`nobody does ${kind}`);
        // on the disk first: a Tiller that dies now must find that it was asked
        // the phone rings all the same: a disk that is full is what it has to tell, and to ring twice does no harm
        await this.log.stored().catch((e: unknown) => {
          if (kind !== 'phone.push') throw e;
        });
        return ended('done', await doer(args));
      } catch (e) {
        return ended('failed', { error: (e instanceof Error ? e.message : String(e)).slice(0, 2000) });
      } finally {
        this.running.delete(id);
      }
    })();
    this.running.set(id, work);
    return work;
  }
}
