// What opens on a tap (REQ-550): a card, a goal with its cards, a goal group, a station, a holder's list, all that is done.
// Drawn in the browser from the view the page carries; it asks for nothing. The phone's back button closes a sheet.
import { cardWhere, placeNames, type Shown } from '@tiller/protocol';
import { testSteps } from '@tiller/world';
import { finished, goalRows, holderRows, stationRows } from '../rows.ts';
import { HOLDER_WORD, NEED_WORD, placeWord, span, stationWord, TYPE_WORD, waitsWords } from '../words.ts';
import type { T } from '../parts.tsx';
import type { RoCard, RoGoal, RoView, RoWorker } from '../view.ts';
import { roleOf, workerIds } from '../scene.ts';
import { shortModel } from '../../format.ts';
import { clock, dayOf, h, opens, when } from './dom.ts';

type Page = { title: string; n?: number; mark?: string; body: (Node | null)[] };
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
/** Rows drawn at once; the rest follow while the person reads. */
const CHUNK = 60;

export class Sheets {
  private readonly box = document.createElement('dialog');
  private readonly stack: { spec: string; top: number }[] = [];
  private v: RoView | undefined;

  constructor(
    private readonly t: T,
    private readonly cover: (yes: boolean) => void,
    private readonly go: (id: string) => void,
  ) {
    this.box.className = 'rop ro-sheet';
    this.box.dataset.testid = 'ro-sheet';
    document.body.append(this.box);
    document.addEventListener('click', this.onClick);
    addEventListener('popstate', this.onPop);
    // the phone's back button and Escape take the same way: one step back in the history
    this.box.addEventListener('cancel', (e) => {
      e.preventDefault();
      history.back();
    });
  }
  destroy(): void {
    document.removeEventListener('click', this.onClick);
    removeEventListener('popstate', this.onPop);
    this.box.remove();
  }

  /** Newer facts: the open sheet shows them where the person reads. */
  data(v: RoView): void {
    this.v = v;
    if (this.stack.length) this.draw(this.box.querySelector('.ro-scroll')?.scrollTop ?? 0);
  }

  private readonly onClick = (e: MouseEvent) => {
    const el = e.target as Element;
    const close = el.closest('[data-close]') ?? (el === this.box ? el : null);
    if (close) return void history.go(close.getAttribute('data-close') === 'one' ? -1 : -this.stack.length);
    const spec = el.closest<HTMLElement>('[data-open]')?.dataset.open;
    if (spec) this.open(spec);
  };
  private readonly onPop = (e: PopStateEvent) => {
    const depth = Number((e.state as { sheet?: number } | null)?.sheet ?? 0);
    if (depth > this.stack.length) return void history.replaceState({ sheet: this.stack.length }, ''); // forward to a sheet that is gone
    this.stack.length = depth;
    if (depth) return this.draw(this.stack[depth - 1]?.top ?? 0);
    this.box.close();
    this.box.replaceChildren();
    this.cover(false);
  };

  open(spec: string): void {
    if (spec.startsWith('go:')) return this.go(spec.slice(3));
    if (!this.v || !this.page(spec, this.v)) return;
    const here = this.stack[this.stack.length - 1];
    if (here?.spec === spec) return;
    if (here) here.top = this.box.querySelector('.ro-scroll')?.scrollTop ?? 0;
    this.stack.push({ spec, top: 0 });
    history.pushState({ sheet: this.stack.length }, '');
    this.cover(true);
    this.draw(0);
    if (!this.box.open) this.box.showModal();
  }

  private draw(top: number): void {
    const { t, v } = this;
    const spec = this.stack[this.stack.length - 1]?.spec;
    const p = v && spec ? this.page(spec, v) : undefined;
    if (!p) return;
    const btn = (what: string, label: string, sign: string) => {
      const b = h('button', '', sign);
      b.dataset.close = what;
      b.setAttribute('aria-label', label);
      return b;
    };
    const scroll = h('div', 'ro-scroll', ...p.body);
    const title = h('h2', '', p.mark ? h('b', 'k', p.mark) : null, p.title, p.n === undefined ? null : h('b', '', p.n));
    const head = h('header', '', this.stack.length > 1 ? btn('one', t('返回'), '‹') : null, title, btn('all', t('关闭'), '×'));
    this.box.replaceChildren(h('div', 'ro-paper', head, scroll));
    this.box.setAttribute('aria-label', p.title);
    this.fill(scroll, top);
    scroll.scrollTop = top;
    scroll.addEventListener('scroll', () => this.fill(scroll), { passive: true });
  }

  private row(v: RoView, key: string, small: (Node | string | null)[] = [], hold?: string): HTMLElement {
    const c = v.cards[key];
    const el = h('button', 'ro-it', h('i', hold ?? c?.h ?? ''), h('div', '', h('p', '', h('b', '', key), c?.t ?? ''), small.some(Boolean) ? h('small', '', ...small) : null));
    return c ? opens(el, `card:${key}`) : el;
  }
  private place(v: RoView, c: RoCard): string {
    return placeWord(v, c.l, c.s, this.t);
  }
  private openRow(v: RoView, key: string): HTMLElement {
    const c = v.cards[key] as RoCard;
    const i = v.items.find((x) => x.key === key);
    const wait = i ? waitsWords(i.waits, this.t) : '';
    return this.row(v, key, [this.place(v, c), h('em', c.h, this.t(HOLDER_WORD[c.h] ?? c.h)), wait ? h('em', '', wait) : null, i?.since ? h('em', '', span(i.since, v.at, this.t)) : null]);
  }
  private doneRow(v: RoView, key: string, day = true): HTMLElement {
    const c = v.cards[key] as RoCard;
    return this.row(v, key, [c.d ? (day ? when(c.d) : clock(c.d)) : null, c.s === 'done' ? null : h('em', '', placeWord(v, c.l, c.s, this.t)), c.b && c.d && c.b < c.d ? h('em', '', `${this.t('用时')} ${span(c.b, c.d, this.t)}`) : null]);
  }
  /** Rows of a long list: the first ones now, the rest as the person comes near. */
  private long(rows: (() => HTMLElement)[]): HTMLElement {
    const list = h('div', 'ro-long', ...rows.slice(0, CHUNK).map((r) => r()));
    let at = CHUNK;
    if (rows.length > CHUNK)
      this.next = () => {
        list.append(...rows.slice(at, at + CHUNK).map((r) => r()));
        at += CHUNK;
        if (at >= rows.length) this.next = undefined;
      };
    return list;
  }
  private next: (() => void) | undefined;
  /** Draws on while less than two screens are left below what is read. */
  private fill(scroll: HTMLElement, top = scroll.scrollTop): void {
    while (this.next && scroll.scrollHeight < top + 3 * Math.max(scroll.clientHeight, 300)) this.next();
  }

  private page(spec: string, v: RoView): Page | undefined {
    this.next = undefined;
    const { t } = this;
    const at = spec.indexOf(':');
    const [kind, id] = at < 0 ? [spec, ''] : [spec.slice(0, at), spec.slice(at + 1)];
    if (kind === 'card') return v.cards[id] ? this.card(id, v.cards[id], v) : undefined;
    if (kind === 'goal') {
      const g = v.goals.find((x) => x.key === id);
      return g ? this.goal(g, v) : undefined;
    }
    if (kind === 'group') {
      const g = v.groups.find((x) => x.name === id);
      const goals = g?.goals.flatMap((k) => v.goals.find((x) => x.key === k) ?? []) ?? [];
      const over = goals.filter((x) => x.over);
      return g ? { title: g.name, body: [this.meter(g.done, g.total, g.pct), h('div', '', ...goals.filter((x) => !x.over).map((x) => this.goalRow(x))), over.length ? h('details', '', h('summary', '', t('已完成 {n} 个').replace('{n}', String(over.length))), ...over.map((x) => this.goalRow(x))) : null] } : undefined;
    }
    if (kind === 'goals') {
      const over = v.goals.filter((g) => g.over).sort((a, b) => ((a.on ?? '') < (b.on ?? '') ? 1 : -1));
      return { title: t('已完成的目标'), n: over.length, body: [h('div', '', ...over.map((g) => this.goalRow(g)))] };
    }
    if (kind === 'station' || kind === 'line') {
      const [line, st] = id.split('/') as [string, string | undefined];
      const rows = stationRows(v, line, st);
      if (!rows) return undefined;
      const { l, s, here, done, n } = rows;
      return { title: s ? (testSteps(l.stations)?.test === s.id ? t('测试站') : stationWord(v, s, t)) : t(l.name),...(s ? { mark: t(l.name) } : {}), n, body: [!done.length || (!s && here.length) ? this.list(here.map((i) => this.openRow(v, i.key))) : null, done.length ? this.long(done.map((k) => () => this.doneRow(v, k))) : null] };
    }
    if (kind === 'holder') {
      const here = holderRows(v, id);
      return { title: t(HOLDER_WORD[id] ?? id), n: here.length, body: [this.list(here.map((i) => this.openRow(v, i.key)))] };
    }
    if (kind === 'worker') {
      const w = workerIds(v.workers).find((x) => x[0] === id)?.[1];
      return w ? this.worker(w, v) : undefined;
    }
    return kind === 'done' ? this.allDone(v) : undefined;
  }
  /** One AI: who it is, what it holds and how far that got. */
  private worker(w: RoWorker, v: RoView): Page {
    const { t } = this;
    const fact = (name: string, val: string) => (val ? h('div', '', h('dt', '', name), h('dd', '', val)) : null);
    const where = w.cards.flatMap((k) => (v.cards[k] ? [`${k} ${t(v.lines.find((l) => l.id === v.cards[k]?.l)?.name ?? '')} · ${this.place(v, v.cards[k] as RoCard)}`] : [])).join('; ');
    return {
      title: [t(roleOf(w)), w.model ? shortModel(w.model) : ''].filter(Boolean).join(' · '),
      body: [
        h('dl', 'ro-facts', fact(t('代理'), w.tool ?? 'AI'), fact(t('做到哪步'), where), fact(t('这一步'), w.stage ? t(w.stage) : ''), fact(t('状态'), t(w.state === 'running' ? '在跑' : w.state === 'stalled' ? '久无进展' : '待命')), fact(t('开工'), w.since ? when(w.since) : '')),
        ...(w.cards.length ? w.cards.map((k) => this.row(v, k)) : [h('p', 'ro-none', w.title || t('没挂卡'))]),
      ],
    };
  }
  private list(rows: HTMLElement[]): HTMLElement {
    return h('div', '', ...(rows.length ? rows : [h('p', 'ro-none', this.t('现在没有'))]));
  }
  private meter(done: number, total: number, pct: number | null, extra?: string): HTMLElement {
    const bar = h('b');
    bar.style.width = `${pct ?? 0}%`;
    return h('div', 'ro-meter', h('i', 'lvl ok', bar), h('small', '', h('span', '', `${done}/${total}${pct === null ? '' : ` · ${pct}%`}`), extra ? h('span', 'end', extra) : null));
  }
  private goalRow(g: RoGoal): HTMLElement {
    const el = h('button', 'ro-goal', h('p', '', h('b', '', g.key), g.title), this.meter(g.done, g.total, g.pct, g.over ? (g.on ? `${this.t('达成')} ${dayOf(g.on).slice(5)}` : this.t('达成')) : g.eta ? `${this.t('预计日期')} ${g.eta.slice(5)}` : ''));
    return opens(el, `goal:${g.key}`);
  }

  private goal(g: RoGoal, v: RoView): Page {
    const { t } = this;
    const { open, done } = goalRows(v, g);
    const part = (name: string, n: number, ...kids: Node[]) => (n ? h('section', '', h('h3', '', name, h('b', '', n)), ...kids) : null);
    return {
      title: g.title,
      mark: g.key,
      body: [
        this.meter(g.done, g.total, g.pct, g.eta && !g.over ? `${t('预计日期')} ${g.eta.slice(5)}` : g.on ? `${t('达成')} ${dayOf(g.on).slice(5)}` : ''),
        g.when ? h('dl', 'ro-facts', h('div', '', h('dt', '', t('怎样算完成')), h('dd', '', g.when))) : null,
        part(t('还没做完'), open.length, h('div', '', ...open.map((k) => this.openRow(v, k)))),
        part(t('做完了'), done.length, this.long(done.map((k) => () => this.doneRow(v, k)))),
      ],
    };
  }

  private card(key: string, c: RoCard, v: RoView): Page {
    const { t } = this;
    const i = v.items.find((x) => x.key === key);
    const need = v.needs.find((n) => n.key === key);
    const goal = v.goals.find((g) => g.key === c.g);
    const workers = v.workers.filter((w) => w.cards.includes(key));
    const fact = (name: string, ...val: (Node | string | null)[]) => (val.some(Boolean) ? h('div', '', h('dt', '', name), h('dd', '', ...val)) : null);
    const line = v.lines.find((l) => l.id === c.l);
    const wait = waitsWords(i?.waits, t);
    const since = i?.since ? span(i.since, v.at, t) : '';
    const steps = c.s === 'done' ? [] : (line?.stations ?? []);
    const here = steps.findIndex((s) => s.id === c.s);
    const seen = new Map(c.w ?? []);
    const track = steps.length ? h('ol', 'ro-track', ...steps.map((s, n) => h('li', n < here ? 'past' : n === here ? 'here' : '', h('i'), h('span', '', stationWord(v, s, t)), n <= here && seen.has(s.id) ? h('time', '', when(seen.get(s.id) as string)) : null))) : null;
    const goalLink = goal ? opens(h('button', 'ro-link', h('b', '', goal.key), goal.title), `goal:${goal.key}`) : null;
    return {
      title: c.x ?? c.t,
      mark: key,
      body: [
        h('p', 'ro-tags', h('em', c.h, t(HOLDER_WORD[c.h] ?? c.h)), c.p ? h('em', c.p === 'P0' ? 'p0' : '', c.p) : null, c.y ? h('em', '', t(TYPE_WORD[c.y] ?? c.y)) : null, h('em', '', cardWhere({ holder: c.h as Shown, ...placeNames(v.lines, c.l, c.s) }, t))),
        need ? h('div', 'ro-need', h('header', '', h('b', '', t(NEED_WORD[need.kind] ?? '等你')), need.since ? h('small', '', `${t('已等')} ${span(need.since, v.at, t)}`) : null), need.ask ? h('p', '', need.ask) : null, need.options ? h('h4', '', need.options.join(' / ')) : null) : null,
        h(
          'dl',
          'ro-facts',
          fact(t('目标'), goalLink),
          fact(t('谁在做'), workers.map((w) => ['AI', w.model?.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2') ?? '', w.cards.length > 1 ? `${t('同时做')} ${w.cards.filter((k) => k !== key).join(', ')}` : ''].filter(Boolean).join(' · ')).join('; ')),
          fact(t('在等'), wait),
          fact(t('这一站'), c.h === 'done' || c.h === 'release' ? '' : since),
          fact(t('开工'), c.b ? when(c.b) : ''),
          fact(t('完成'), c.d ? when(c.d) : ''),
          fact(t('用时'), c.b && c.d && c.b < c.d ? span(c.b, c.d, t) : ''),
          fact(t('返工'), c.r ? `${c.r - 1} ${t('次')}` : ''),
          fact('PR', c.q?.map((n) => `#${n}`).join(', ') ?? ''),
          c.v ? h('div', '', h('dt', '', t('怎样算完成')), h('dd', '', h('ul', '', ...c.v.map((x) => h('li', '', x))))) : null,
        ),
        track,
      ],
    };
  }

  private allDone(v: RoView): Page {
    const keys = finished(v);
    const n = new Map<string, number>();
    const day = (k: string) => (v.cards[k]?.d ? dayOf(v.cards[k]?.d as string) : '');
    for (const k of keys) n.set(day(k), (n.get(day(k)) ?? 0) + 1);
    let last: string | undefined;
    const rows = keys.map((k) => {
      const d = day(k);
      const first = d !== last;
      last = d;
      return () => {
        const r = this.doneRow(v, k, false);
        if (!first) return r;
        const x = new Date(`${d}T12:00:00`);
        return h('div', '', h('h3', 'ro-day', d ? `${d.slice(5)} ${this.t(WEEK[x.getDay()] as string)}` : this.t('没记日期'), h('b', '', n.get(d))), r);
      };
    });
    return { title: this.t('做完的卡'), n: keys.length, body: [this.long(rows)] };
  }
}
