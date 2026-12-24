import type { MachinesView } from '../views.ts';
import { known } from '../format.ts';
// The physical machines of the machine room: every machine that is read, and every host a runner names that is not one
// of them. Each gets one platform in the plant, this computer first.
export function bayIds(machines: string[], hosts: string[], local?: string): string[] {
  const all = [...new Set([...machines, ...hosts])];
  return all.sort((a, b) => Number(b === local) - Number(a === local));
}

/**
 * The heavy slots of all machines as one row, in the order their platforms are drawn: a job's slot counts on from the
 * machines before it, and `hosts` names each slot's machine. What waits is the first machine's: only there calls queue.
 */
export function pooled<J extends { slot: number }, H extends { used: number; total: number; jobs?: J[] }>(ids: string[], of: (id: string) => H | undefined): (H & { hosts: string[] }) | undefined {
  const all = ids.flatMap((id) => {
    const h = of(id);
    return h ? [{ id, h }] : [];
  });
  if (!all[0]) return undefined;
  const hosts: string[] = [];
  const jobs: J[] = [];
  let used = 0;
  for (const { id, h } of all) {
    jobs.push(...(h.jobs ?? []).map((j) => ({ ...j, slot: hosts.length + j.slot })));
    for (let i = 0; i < h.total; i++) hosts.push(id);
    used += h.used;
  }
  return { ...all[0].h, used, total: hosts.length, hosts, ...(jobs.length ? { jobs } : {}) };
}

/** The same from the machines view: this computer's slots first, then those it has on others. */
export function allHeavy(view: MachinesView | undefined): MachinesView['machines'][number]['heavy'] {
  const local = view?.machines.find((m) => m.name === view.local) ?? view?.machines[0];
  const own = local?.heavy;
  if (!view || !own || !known(own)) return own;
  const v = pooled(bayIds(view.machines.map((m) => m.name), [], local.name), (id) => {
    const h = view.machines.find((m) => m.name === id)?.heavy;
    return h && known(h) ? h.v : undefined;
  });
  return v ? { ...own, v } : own;
}
