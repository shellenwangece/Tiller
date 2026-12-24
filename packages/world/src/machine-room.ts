// The machine room's moving part: what each cabinet (machine, runner rack, heavy bay) does now, from the facts of the
// last update. A cabinet with nothing to do gets nothing: idle is still. Its fan turns with its load, a job's parcel
// slides in from the card's crate and back, waiting jobs stand in a line before the first bay.
import type { Vec3 } from './layout.ts';
import { badge, fan, FX_COLOR, smoke, type FxKind, type JobKind } from './jobfx.ts';
import type { World, WorldInput } from './world.ts';

export type Job = { kind: JobKind; /** The card it works on, when that is known. */ card?: string };

type Spot = { x: number; y: number; z: number };
type Unit = { at: Spot; kinds: { kind: FxKind; card?: string; n?: number }[]; /** undefined: no fan. */ cpu?: number | null; warn?: boolean; flicker?: boolean; raised?: boolean; /** A heavy bay: smaller, and every second one's picture further in front. */ bay?: 'low' | 'high'; /** Its fan stands here, from the cabinet's middle. */ fanAt?: [number, number] };
type Parcel = { card?: string; kind: JobKind; to: Spot; from: Spot; t0: number; back?: boolean };

/** Seconds a parcel takes between its crate and its cabinet. */
const SLIDE = 1.4;

export class MachineRoom {
  private units: Unit[] = [];
  private readonly parcels = new Map<string, Parcel>();
  private queued: { at: Vec3; n: number } | null = null;
  private words: Partial<Record<FxKind, string>> = {};
  private first = true;

  constructor(private readonly w: World) {}

  /** `platforms`: each machine stands on its own platform, racks close beside it. */
  update(input: WorldInput, machines: Map<string, Spot>, racks: Map<string, Spot>, bays: Vec3[], crate: (card: string) => Spot | undefined, platforms = false): void {
    this.words = input.fxWords ?? {};
    const units: Unit[] = [];
    const parcels = new Map<string, Omit<Parcel, 'from' | 't0'>>();
    const jobs = input.heavy?.jobs ?? [];
    const bayed = new Set<number>();
    for (const j of jobs) {
      const at = bays[j.slot - 1];
      if (!at) continue;
      bayed.add(j.slot);
      units.push({ at: { x: at[0], y: platforms ? 1.2 : 2.6, z: at[2] }, kinds: [{ kind: j.kind, ...(j.card ? { card: j.card } : {}) }], ...(platforms ? { bay: j.slot % 2 ? ('low' as const) : ('high' as const) } : {}) });
      parcels.set(`bay:${j.slot}`, { kind: j.kind, ...(j.card ? { card: j.card } : {}), to: { x: at[0], y: 0.9, z: at[2] + 1.4 } });
    }
    for (const m of input.machines ?? []) {
      const e = machines.get(m.id);
      if (!e) continue;
      // jobs that have a bay of their own are drawn there, the others on their machine
      const kinds: Unit['kinds'] = m.bayed && bayed.size ? [] : (m.jobs ?? []).map((j) => ({ ...j }));
      if (m.ai) kinds.push({ kind: 'ai', n: m.ai });
      if (m.state === 'bad') kinds.push({ kind: 'fault' });
      // on a platform the first rack stands right of the unit: the fan goes in front of it, to the left
      units.push({ at: e, kinds, cpu: m.cpu ?? null, warn: m.state === 'warn', ...(platforms ? { fanAt: [-1.6, 3] as [number, number] } : {}) });
    }
    for (const r of input.racks ?? []) {
      const e = racks.get(r.id);
      if (!e) continue;
      const kind: FxKind | undefined = r.state === 'off' ? 'fault' : r.state === 'busy' ? (r.job ?? 'other') : undefined;
      // a rack's badge sits on its front, above the name that hangs under it
      units.push({ at: e, raised: true, kinds: kind ? [{ kind, ...(r.card ? { card: r.card } : {}) }] : [], flicker: !!input.releasing && r.state !== 'off' });
      if (r.state === 'busy') parcels.set(`rack:${r.id}`, { kind: r.job ?? 'other', ...(r.card ? { card: r.card } : {}), to: { x: e.x, y: 0.9, z: e.z + 2.4 } });
    }
    this.units = units;
    this.queued = input.heavy?.queued && bays[0] ? { at: bays[0], n: input.heavy.queued } : null;

    const t = this.w.t;
    for (const [key, p] of parcels) {
      const have = this.parcels.get(key);
      if (have && !have.back && have.card === p.card) Object.assign(have, p);
      else {
        // what already ran when the page opened does not slide in
        const from = p.card ? crate(p.card) : undefined;
        this.parcels.set(key, { ...p, from: from ? { x: from.x, y: from.y, z: from.z } : p.to, t0: this.first ? t - SLIDE : t });
      }
    }
    for (const [key, p] of this.parcels) {
      if (parcels.has(key) || p.back) continue;
      const home = p.card ? crate(p.card) : undefined;
      if (home) Object.assign(p, { back: true, from: p.to, to: { x: home.x, y: home.y, z: home.z }, t0: t });
      else this.parcels.delete(key);
    }
    this.first = false;
  }

  /** The pictures on screen now ("test", "ai", ...). */
  shown(): string[] {
    return this.units.flatMap((u) => u.kinds.map((k) => k.kind)).sort();
  }

  draw(): void {
    const w = this.w;
    const c = w.ctx;
    const K = w.K;
    const t = w.t;
    const r = Math.max(9, Math.min(24, 1.25 * K));
    for (const [key, p] of this.parcels) {
      const f = w.reduce ? 1 : Math.min(1, (t - p.t0) / SLIDE);
      if (p.back && f >= 1) {
        this.parcels.delete(key);
        continue;
      }
      const e = f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2;
      const x = p.from.x + (p.to.x - p.from.x) * e;
      const y = p.from.y + (p.to.y - p.from.y) * e + Math.sin(Math.PI * e) * 2;
      const z = p.from.z + (p.to.z - p.from.z) * e;
      this.crate(x, y, z, FX_COLOR[p.kind]);
    }
    if (this.queued) {
      const { at, n } = this.queued;
      for (let i = 0; i < Math.min(6, n); i++) this.crate(at[0] - 3 - i * 1.3, 0.5 + Math.abs(Math.sin(t * 2 - i * 0.6)) * 0.15, at[2] + 0.6, '#f2c94c');
    }
    for (const u of this.units) {
      const { x, y, z } = u.at;
      const main = u.kinds[0]?.kind;
      // a ring on the floor breathes under what works or needs a look
      if (main || u.warn) {
        const col = main ? FX_COLOR[main] : '#f2c94c';
        const beat = (t * (main === 'fault' ? 1.6 : main ? 0.8 : 0.45)) % 1;
        w.ring(x, 0.95, z, (u.raised ? 1.4 : 2.2) + beat * (u.raised ? 0.6 : 1.6), col, 2.5, 0.85 * (1 - beat));
      }
      if (u.flicker && Math.floor(t * 5) % 2 === 0) {
        c.fillStyle = '#ff9a2f';
        for (let i = 0; i < 3; i++) {
          c.beginPath();
          c.arc(w.SX(x, y + 1 + i * 0.6, z + 1.2), w.SY(x, y + 1 + i * 0.6, z + 1.2), Math.max(2, 0.18 * K), 0, 6.2832);
          c.fill();
        }
      }
      if (u.cpu !== undefined) {
        const [dx, dz] = u.fanAt ?? [2.7, 1.3];
        w.prism(x + dx - 0.7, z + dz - 0.7, x + dx + 0.7, z + dz + 0.7, 0.5, 1.3, '#5b6474');
        const fx = w.SX(x + dx, 1.32, z + dz);
        const fy = w.SY(x + dx, 1.32, z + dz);
        fan(c, fx, fy, Math.max(5, 0.62 * K), u.cpu, t);
        if (u.cpu !== null && u.cpu > 90) smoke(c, fx, fy - 0.3 * K, Math.max(4, 0.5 * K), t);
      }
      const [up, front] = u.raised ? [2.6, 0.9] : u.bay === 'high' ? [0.9, 4.4] : u.bay ? [0.9, 1.4] : [0.9, 1.9];
      const bx = w.SX(x, y + up, z + front);
      const by = w.SY(x, y + up, z + front);
      const size = u.bay ? r * 0.8 : r;
      u.kinds.forEach((k, i) => {
        const X = bx + (i - (u.kinds.length - 1) / 2) * r * 2.2;
        badge(c, k.kind, X, by, size, t);
        this.tag(k, X, by + size * 1.55, r);
      });
    }
  }

  /** A small parcel with a band in the colour of its job. */
  private crate(x: number, y: number, z: number, band: string): void {
    this.w.prism(x - 0.5, z - 0.5, x + 0.5, z + 0.5, y, y + 0.8, '#e2b15a');
    this.w.prism(x - 0.52, z - 0.14, x + 0.52, z + 0.14, y + 0.6, y + 0.82, band);
  }

  /** Under a badge: what it is, how many, on which card. Only where there is room for words. */
  private tag(k: Unit['kinds'][number], x: number, y: number, r: number): void {
    const text = [this.words[k.kind], k.n && k.n > 1 ? `×${k.n}` : '', k.card].filter(Boolean).join(' ');
    if (!text || r < 13) return;
    const c = this.w.ctx;
    const fs = Math.max(10, Math.min(12.5, r * 0.6));
    c.font = `700 ${fs}px Geist, "Noto Sans SC", sans-serif`;
    const wide = c.measureText(text).width + fs * 0.9;
    c.fillStyle = 'rgba(28,34,51,.9)';
    c.beginPath();
    c.roundRect(x - wide / 2, y - fs * 0.75, wide, fs * 1.5, fs * 0.4);
    c.fill();
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x, y + 0.5);
    c.textAlign = 'start';
  }
}
