// The first script of the static phone page (REQ-537), put into it as text: plain browser JavaScript, no imports.
// It shows times in the phone's own zone, says by the phone's own clock how old the data is, and asks for the same
// address again: a newer copy takes the place of the old one without moving the page. As soon as the packed parts
// have arrived it opens them and starts what answers a tap (client/main.ts, REQ-550), before the pictures of the drawing are
// here; without that the page still reads and ages.
(() => {
  const OLD_MS = 180_000;
  const EVERY_MS = 20_000;
  // in two pieces: the whole mark may stand in the file only once
  const REST = ['<!--', 'rest-->'].join('');
  /** What the person moves or set stays when the text round it is replaced. */
  const KEEP = ['.ro-frame', '.ro-views', '.ro-tabs'];
  const root = () => document.getElementById('root');
  const en = document.documentElement.lang === 'en';
  const two = (n) => String(n).padStart(2, '0');
  const say = (iso, day) => {
    const d = new Date(iso);
    const md = `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    if (day) return md;
    const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
    return d.toDateString() === new Date().toDateString() ? hm : `${md} ${hm}`;
  };
  const ago = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const [n, zh, e] = s < 60 ? [s, '秒前', 's ago'] : s < 3600 ? [Math.floor(s / 60), '分钟前', 'min ago'] : s < 172_800 ? [Math.floor(s / 3600), '小时前', 'h ago'] : [Math.floor(s / 86_400), '天前', 'days ago'];
    return `${n} ${en ? e : zh}`;
  };
  const made = (el) => Date.parse(el?.querySelector('main')?.dataset.at ?? '');
  const buildOf = (doc) => doc.querySelector('meta[name=build]')?.content;
  const times = () => {
    for (const t of root().querySelectorAll('time')) t.textContent = say(t.dateTime, t.hasAttribute('data-day'));
  };
  const age = () => {
    const ms = Date.now() - made(root());
    for (const a of root().querySelectorAll('[data-age]')) a.textContent = ago(ms);
    root().querySelector('main').classList.toggle('old', !(ms < OLD_MS));
  };
  /** The packed text of a part of the page, or nothing in a browser that cannot open it. */
  const unpack = async (doc, id) => {
    const el = doc.getElementById(id);
    if (!el || typeof DecompressionStream === 'undefined') return undefined;
    const bytes = Uint8Array.from(atob(el.textContent), (c) => c.charCodeAt(0));
    return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
  };
  /** The text of the page up to the parts that are the same in every copy of this build. */
  const front = async (r) => {
    const read = r.body.getReader();
    const dec = new TextDecoder();
    let s = '';
    for (;;) {
      const { done, value } = await read.read();
      s += done ? dec.decode() : dec.decode(value, { stream: true });
      const end = s.indexOf(REST, Math.max(0, s.length - (value?.length ?? 0) - REST.length));
      if (end >= 0) void read.cancel().catch(() => undefined);
      if (done || end >= 0) return end >= 0 ? s.slice(0, end) : s;
    }
  };
  let update;
  const again = async () => {
    if (document.hidden) return;
    try {
      const r = await fetch(location.href.replace(/#.*/, ''), { cache: 'no-store' });
      if (!r.ok) return;
      const doc = new DOMParser().parseFromString(await front(r), 'text/html');
      const next = doc.getElementById('root');
      // another page stands here now, or a new build of this one
      if (!made(next) || buildOf(doc) !== buildOf(document)) return void location.reload();
      if (made(next) <= made(root())) return;
      const view = update && (await unpack(doc, 'data'));
      const open = [...root().querySelectorAll('details[open]')].map((d) => d.dataset.fold);
      for (const d of next.querySelectorAll('details')) d.open = open.includes(d.dataset.fold);
      next.querySelector('main').dataset.tab = root().querySelector('main').dataset.tab;
      const plant = root().querySelector('.ro-plant');
      if (plant) next.querySelector('.ro-plant')?.classList.add(...plant.classList);
      const fresh = document.adoptNode(next);
      for (const k of KEEP) {
        const mine = root().querySelector(k);
        if (mine) fresh.querySelector(k)?.replaceWith(mine);
      }
      root().replaceWith(fresh);
      times();
      age();
      if (view) update(view);
    } catch {
      // no network: the age goes on counting
    }
  };
  const whole = new Promise((r) => document.addEventListener('DOMContentLoaded', r));
  // called by the line after the packed script
  window.tillerStart = async () => {
    try {
      const [view, code] = await Promise.all([unpack(document, 'data'), unpack(document, 'app')]);
      if (!view || !code) return;
      const s = document.createElement('script');
      s.textContent = code.app;
      document.head.append(s);
      update = window.tillerPhone({ view, words: code.words, art: whole.then(() => JSON.parse(document.getElementById('art').textContent)) });
      document.documentElement.classList.add('taps');
    } catch (e) {
      console.error(e);
    }
  };
  times();
  age();
  setInterval(age, 1000);
  setInterval(again, EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    age();
    void again();
  });
})();
