// The machine room's moving part: what each cabinet (machine, runner rack, heavy bay) does now, from the facts of the
// last update. A cabinet with nothing to do gets nothing: idle is still. Its fan turns with its load, a job's parcel
// slides in from the card's crate and back, waiting jobs stand in a line before the first bay. Under the pointer each
// of these says what it is, in the words the page gave.
import { FAN } from './footprint.ts';
import type { Vec3 } from './layout.ts';
import { badge, fan, FX_COLOR, PARCEL, settle, smoke, type Box, type FxKind, type JobKind } from './jobfx.ts';
import type { World, WorldInput } from './world.ts';

export type Job = { kind: JobKind; /** The card it works on, when that is known. */ card?: string; /** What the pointer is told over it. */ tip?: string };

type Spot = { x: number; y: number; z: number };
type Kind = { kind: FxKind; card?: string; n?: number; tip?: string };
type Unit = { at: Spot; kinds: Kind[]; /** undefined: no fan. */ cpu?: number | null; warn?: boolean; flicker?: boolean; raised?: boolean; /** A heavy bay on a platform: a smaller picture. */ bay?: boolean; /** Its job is written on the heavy bays' sign: only the card under its picture. */ listed?: boolean; /** Its fan stands here, from the cabinet's middle. */ fanAt?: [number, number]; fanTip?: string; /** Said over the cabinet itself. */ tip?: string };
type Parcel = { /** The sprite of its card's parcel. */ n?: string; card?: string; kind: JobKind; tip?: string; to: Spot; from: Spot; t0: number; back?: boolean };

/** Seconds a parcel takes between its crate and its cabinet. */
const SLIDE = 1.4;

export class MachineRoom {
  private units: Unit[] = [];
  private readonly parcels = new Map<string, Parcel>();
  private queued: { at: Vec3; n: number; tip?: string; each: { kind: JobKind; tip?: string }[] } | null = null;
  private words: Partial<Record<FxKind, string>> = {};
  private bays: { at: Vec3; tip: string }[] = [];
  private slots: Vec3[] = [];
  /** The waiting plot: the line of waiting calls stands along its back. */
  private plot: [number, number, number, number] | undefined;
  /** What the pointer can rest on, as last drawn: the later entry lies on top. */
  private hits: (Box & { tip: string })[] = [];
  private first = true;

  constructor(private readonly w: World) {}

  /** `platforms`: each machine stands on its own platform, racks close beside it. */
  update(input: WorldInput, machines: Map<string, Spot>, racks: Map<string, Spot>, bays: Vec3[], crate: (card: string) => (Spot & { n?: string }) | undefined, platforms = false, plot?: [number, number, number, number]): void {
    this.plot = plot;
    this.words = input.fxWords ?? {};
    const units: Unit[] = [];
    const parcels = new Map<string, Omit<Parcel, 'from' | 't0'>>();
    const jobs = input.heavy?.jobs ?? [];
    const bayed = new Set<number>();
    for (const j of jobs) {
      const at = bays[j.slot - 1];
      if (!at) continue;
      bayed.add(j.slot);
      const what = { kind: j.kind, ...(j.card ? { card: j.card } : {}), ...(j.tip ? { tip: j.tip } : {}) };
      units.push({ at: { x: at[0], y: platforms ? 1.2 : 2.6, z: at[2] }, kinds: [what], ...(platforms ? { bay: true, listed: true } : {}) });
      // on the floor in front of the bay, under its number
      parcels.set(`bay:${j.slot}`, { ...what, to: { x: at[0], y: 0.9, z: at[2] + 2.2 } });
    }
    this.slots = bays;
    this.bays = bays.flatMap((at, i) => (input.heavy?.tips?.[i] ? [{ at, tip: input.heavy.tips[i] as string }] : []));
    for (const m of input.machines ?? []) {
      const e = machines.get(m.id);
      if (!e) continue;
      // jobs that have a bay of their own are drawn there, the others on their machine
      const kinds: Kind[] = m.bayed && bayed.size ? [] : (m.jobs ?? []).map((j) => ({ ...j }));
      if (m.ai) kinds.push({ kind: 'ai', n: m.ai, ...(m.tips?.ai ? { tip: m.tips.ai } : {}) });
      if (m.state === 'bad') kinds.push({ kind: 'fault', ...(m.tips?.fault ? { tip: m.tips.fault } : {}) });
      // on a platform the fan is as big as the cabinet and has floor of its own left of it (footprint.ts)
      units.push({ at: e, kinds, cpu: m.cpu ?? null, warn: m.state === 'warn', ...(platforms ? { fanAt: [FAN.dx, FAN.dz] as [number, number] } : {}),...(m.tips?.fan ? { fanTip: m.tips.fan } : {}) });
    }
    for (const r of input.racks ?? []) {
      const e = racks.get(r.id);
      if (!e) continue;
      const kind: FxKind | undefined = r.state === 'off' ? 'fault' : r.state === 'unread' ? 'unread' : r.state === 'busy' ? (r.job ?? 'unknown') : undefined;
      const tip = r.tip ? { tip: r.tip } : {};
      // a rack's badge sits on its front, above the name that hangs under it
      units.push({ at: e, raised: true, kinds: kind ? [{ kind, ...(r.card ? { card: r.card } : {}), ...tip }] : [], flicker: !!input.releasing && r.state !== 'off' && r.state !== 'unread', ...tip });
      if (r.state === 'busy') parcels.set(`rack:${r.id}`, { kind: r.job ?? 'unknown', ...(r.card ? { card: r.card } : {}), ...tip, to: { x: e.x, y: 0.9, z: e.z + 2.4 } });
    }
    this.units = units;
    this.queued = input.heavy?.queued && bays[0] ? { at: bays[0], n: input.heavy.queued, each: input.heavy.waiting ?? [], ...(input.heavy.queueTip ? { tip: input.heavy.queueTip } : {}) } : null;

    const t = this.w.t;
    for (const [key, p] of parcels) {
      const have = this.parcels.get(key);
      if (have && !have.back && have.card === p.card) Object.assign(have, p);
      else {
        // what already ran when the page opened does not slide in
        const from = p.card ? crate(p.card) : undefined;
        this.parcels.set(key, { ...p, ...(from?.n ? { n: from.n } : {}), from: from ? { x: from.x, y: from.y, z: from.z } : p.to, t0: this.first ? t - SLIDE : t });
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

  /** The words for what lies under a point of the stage; undefined: nothing of the machine room. */
  tipAt(x: number, y: number): string | undefined {
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i] as Box & { tip: string };
      if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) return h.tip;
    }
    return undefined;
  }

  /** The big fans of the platforms. Drawn before everything that stands, so none hides a cabinet, a rack or a person. */
  drawFans(): void {
    for (const u of this.units) if (u.fanAt) this.fanOf(u, u.fanAt[0], u.fanAt[1], FAN.half, FAN.top, FAN.r * this.w.K);
  }

  /** A fan on its base: `half` the base's side, `top` its height, `r` the disc in pixels. Smoke over a hot one. */
  private fanOf(u: Unit, dx: number, dz: number, half: number, top: number, r: number): void {
    const w = this.w;
    const [x, z] = [u.at.x + dx, u.at.z + dz];
    const cpu = u.cpu ?? null;
    w.prism(x - half, z - half, x + half, z + half, 0.5, top, '#5b6474');
    const fx = w.SX(x, top + 0.02, z);
    const fy = w.SY(x, top + 0.02, z);
    fan(w.ctx, fx, fy, r, cpu, w.t);
    if (cpu !== null && cpu > 90) smoke(w.ctx, fx, fy - 0.48 * r, 0.8 * r, w.t);
  }

  /** `taken`: the labels over the drawing (stage pixels); no badge is put under one. */
  draw(taken: Box[] = []): void {
    const w = this.w;
    const c = w.ctx;
    const K = w.K;
    const t = w.t;
    const r = Math.max(9, Math.min(24, 1.25 * K));
    this.hits = [];
    const hit = (x: number, y: number, z: number, wide: number, high: number, tip: string | undefined) => {
      if (tip) this.hits.push({ x: w.SX(x, y, z) - (wide * K) / 2, y: w.SY(x, y, z) - (high * K) / 2, w: wide * K, h: high * K, tip });
    };
    for (const b of this.bays) hit(b.at[0], 0.6, b.at[2], 2.4, 2.4, b.tip);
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
      this.crate(x, y, z, p.n);
      hit(x, y + 0.4, z, 1.6, 1.6, p.tip);
    }
    if (this.queued) {
      const { at, n, tip, each } = this.queued;
      for (let i = 0; i < Math.min(7, n); i++) {
        // in one row along the back of the waiting plot; with no plot two abreast, left of the first bay and back from it
        const x = this.plot ? this.plot[2] - 0.8 - i * 1.15 : at[0] - 1.6 - (i % 2) * 1.4;
        const z = this.plot ? this.plot[1] + 0.8 : at[2] + 0.6 - Math.floor(i / 2) * 1.6;
        const one = each[i];
        this.crate(x, 0.5 + Math.abs(Math.sin(t * 2 - i * 0.6)) * 0.15, z);
        hit(x, 0.9, z, 1.3, 1.4, one?.tip ?? tip);
      }
    }
    // every bay has its slot's number painted in its middle, taken or empty: over the parcels, and no badge over it
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const numbers: Box[] = [];
    this.slots.forEach((at, i) => {
      const x = w.SX(at[0], 0.7, at[2]);
      const y = w.SY(at[0], 0.7, at[2]);
      const fs = Math.max(8, 0.65 * K);
      const box = { x: x - fs * 0.6, y: y - fs * 0.65, w: fs * 1.2, h: fs * 1.3 };
      numbers.push(box);
      c.fillStyle = 'rgba(255,255,255,.94)';
      c.beginPath();
      c.roundRect(box.x, box.y, box.w, box.h, fs * 0.3);
      c.fill();
      c.font = `800 ${fs}px Geist, sans-serif`;
      c.fillStyle = '#3a4662';
      c.fillText(String(i + 1), x, y + 0.5);
    });
    c.textAlign = 'start';
    const badges: { k: Kind; x: number; y: number; size: number; wide: number; high: number; text: string }[] = [];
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
      hit(x, y + 2, z, 2.6, 4, u.tip);
      if (u.fanAt) hit(x + u.fanAt[0], FAN.top, z + u.fanAt[1], 2 * FAN.half, 2 * FAN.r, u.fanTip);
      else if (u.cpu !== undefined) {
        this.fanOf(u, 2.7, 1.3, 0.7, 1.3, Math.max(5, 0.62 * K));
        hit(x + 2.7, 1.1, z + 1.3, 1.8, 1.4, u.fanTip);
      }
    }
    // the pictures last, over every fan and ring
    for (const u of this.units) {
      const { x, y, z } = u.at;
      // a unit on a platform (it has `fanAt`) shows above and left of the first rack, clear of that rack's words
      const [side, up, front] = u.raised ? [0, 3.1, 0.9] : u.bay ? [0, 1.4, 0.4] : u.fanAt ? [-1, 5, 0.9] : [0, 0.9, 1.9];
      const bx = w.SX(x + side, y + up, z + front);
      const by = w.SY(x + side, y + up, z + front);
      const size = u.bay ? r * 0.8 : r;
      u.kinds.forEach((k, i) => {
        const text = this.tagText(k, r, u.listed);
        const wide = Math.max(2 * size, text ? this.tagWidth(text, r) : 0);
        badges.push({ k, x: bx + (i - (u.kinds.length - 1) / 2) * r * 2.2, y: by, size, wide, high: text ? size * 2.55 + this.tagSize(r) * 0.75 : 2 * size, text });
      });
    }
    // the ones in front keep their places; one that would cover another moves aside, on a line to where it belongs
    badges.sort((a, b) => b.y - a.y || a.x - b.x);
    const at = settle(badges.map((b) => ({ x: b.x - b.wide / 2, y: b.y - b.size, w: b.wide, h: b.high })), [...taken, ...numbers]);
    badges.forEach((b, i) => {
      const box = at[i] as Box;
      const x = box.x + box.w / 2;
      if (Math.abs(x - b.x) > 1 || Math.abs(box.y + b.size - b.y) > 1) {
        c.strokeStyle = FX_COLOR[b.k.kind];
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(x, box.y + b.size);
        c.lineTo(b.x, b.y);
        c.stroke();
      }
    });
    badges.forEach((b, i) => {
      const box = at[i] as Box;
      const [x, y] = [box.x + box.w / 2, box.y + b.size];
      badge(c, b.k.kind, x, y, b.size, t);
      if (b.text) this.tag(b.text, x, y + b.size * 1.55, r);
      if (b.k.tip) this.hits.push({ ...box, tip: b.k.tip });
    });
  }

  /** The same parcel as on the belts, in its line's colour; one with no card known wears the first. */
  private crate(x: number, y: number, z: number, n = 'crate0'): void {
    this.w.draw(n, 0, x, y, z, PARCEL);
  }

  /** What stands under a badge: what it is, how many, on which card. Only where there is room for words. */
  private tagText(k: Kind, r: number, cardOnly = false): string {
    return r < 13 ? '' : [cardOnly ? '' : this.words[k.kind], k.n && k.n > 1 ? `×${k.n}` : '', k.card].filter(Boolean).join(' ');
  }

  private tagSize(r: number): number {
    return Math.max(10, Math.min(12.5, r * 0.6));
  }

  private tagWidth(text: string, r: number): number {
    const c = this.w.ctx;
    const fs = this.tagSize(r);
    c.font = `700 ${fs}px Geist, "Noto Sans SC", sans-serif`;
    return c.measureText(text).width + fs * 0.9;
  }

  private tag(text: string, x: number, y: number, r: number): void {
    const c = this.w.ctx;
    const fs = this.tagSize(r);
    const wide = this.tagWidth(text, r);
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
