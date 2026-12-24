// The version line of both home pages (REQ-651): where production, the release branch, the test site and the test branch
// stand, and what is on the way between them. Every number is the length of the list it opens.
import { ticketTitle } from '../format.ts';
import { Time, type T } from '../readonly/parts.tsx';
import type { VersionCard, Versions as View } from '../views.ts';

/** Rows seen without a tap. */
const SHOW = 3;
const KIND = { fix: '修复', new: '新增' } as const;
/** A title that already says what it is gets no second word. */
const SAYS = /^(修复|修|新增|新加)/;

type Open = (key: string) => void;

/** A card's title is its whole description; a row says its first sentence. A bracket inside it stays, one at its end goes. */
function sentence(title: string): string {
  const s = ticketTitle(title);
  let depth = 0;
  let end = 0;
  for (; end < s.length; end++) {
    const c = s[end] as string;
    if (c === '（' || c === '(') depth++;
    else if ((c === '）' || c === ')') && depth) depth--;
    else if (!depth && ('。；'.includes(c) || (c === '.' && s[end + 1] === ' ') || (c === '：' && end >= 10))) break;
  }
  const first = s.slice(0, end);
  return first.replace(/\s*(（[^（）]*）|\([^()]*\))\s*$/, '') || first;
}
/** A card the nightly tests made: its title is a test's own name, which says nothing to a reader. */
const NIGHTLY = /^(Nightly (E2E|test:db)\b|夜间\s*(E2E|test:db))/i;

function Card({ c, t, open }: { c: VersionCard; t: T; open: Open | undefined }) {
  const title = sentence(c.title);
  return (
    <li>
      <button type="button" data-open={`card:${c.key}`} title={c.key} onClick={open ? () => open(c.key) : undefined}>
        {c.kind && !SAYS.test(title) ? `${t(KIND[c.kind])}${t('：')}` : ''}
        {title}
      </button>
    </li>
  );
}

/** All the nightly failures of a part are one sentence, with a key to open each. */
function Nightly({ cards, t, open }: { cards: VersionCard[]; t: T; open: Open | undefined }) {
  return (
    <li className="ver-night">
      {t('夜间自动测试出问题的有 {n} 项').replace('{n}', String(cards.length))}
      <span>
        {cards.map((c) => (
          <button key={c.key} type="button" data-open={`card:${c.key}`} onClick={open ? () => open(c.key) : undefined}>
            {c.key}
          </button>
        ))}
      </span>
    </li>
  );
}

function Part({ id, name, cards, t, open }: { id: string; name: string; cards: VersionCard[]; t: T; open: Open | undefined }) {
  const night = cards.filter((c) => NIGHTLY.test(c.title));
  const rest = cards.filter((c) => !NIGHTLY.test(c.title));
  // one row alone is not worth a line that hides it
  const n = rest.length <= SHOW + 1 ? rest.length : SHOW;
  const row = (c: VersionCard) => <Card key={c.key} c={c} t={t} open={open} />;
  return (
    <section className={`ver-part ${id}`} data-part={id}>
      <h3>
        {t(name)}
        <b data-count={id}>{cards.length}</b>
        <small>{t('项')}</small>
      </h3>
      {cards.length ? (
        <ul>
          {night.length ? <Nightly cards={night} t={t} open={open} /> : null}
          {rest.slice(0, n).map(row)}
        </ul>
      ) : (
        <p>{t('现在没有')}</p>
      )}
      {rest.length > n ? (
        <details data-fold={`ver-${id}`}>
          <summary>{t('还有 {n} 项，点开看').replace('{n}', String(rest.length - n))}</summary>
          <ul>{rest.slice(n).map(row)}</ul>
        </details>
      ) : null}
    </section>
  );
}

/** The share of the line each stretch gets: by its changes. A stretch with none is a short gap, one with some has room for its word. */
function widths(counts: number[]): number[] {
  const min = counts.map((n) => (n ? 18 : 3));
  const all = counts.reduce((a, b) => a + b, 0);
  const rest = 100 - min.reduce((a, b) => a + b, 0);
  return counts.map((n, i) => (min[i] as number) + rest * (all ? n / all : 1 / counts.length));
}

function Stop({ id, name, at, note, x, t }: { id: string; name: string; at: { sha: string; at?: string } | undefined; note?: string | undefined; x?: number; t: T }) {
  return (
    <div className={`ver-stop ${id}`} data-stop={id} title={at?.sha.slice(0, 7)} style={x === undefined ? undefined : { left: `${x}%` }}>
      <b>{name}</b>
      {at?.at ? <Time iso={at.at} /> : <small>{t('未知')}</small>}
      {note ? <small>{t(note)}</small> : null}
      <i />
    </div>
  );
}

export function Versions({ v, t, open }: { v: View; t: T; open?: Open }) {
  const same = v.main && v.production ? v.main.sha === v.production.sha : undefined;
  // nothing is said to go out tonight while the release branch holds nothing production lacks
  const tonight = v.tonight.length > 0;
  const ready = v.auto ? '验过，自动进 {main}' : '验过，等进 {main}';
  // one point while both are the same build: a line between them would read as something on its way
  const legs = [
    ...(same ? [] : [{ id: 'tonight', n: v.tonight.length, word: tonight ? t('今晚要上线') : '' }]),
    { id: 'ready', n: v.ready.length, word: t(same ? ready : '验过').replace('{main}', v.names.main) },
    { id: 'verifying', n: v.verifying.length, word: t('验收中') },
    { id: 'queued', n: v.queued.length, word: t('排队中') },
  ];
  const w = widths(legs.map((l) => l.n));
  const from = (i: number): number => w.slice(0, i).reduce((a, b) => a + b, 0);
  const at = (id: string): number => from(legs.findIndex((l) => l.id === id));
  return (
    <div className="ver" data-testid="versions">
      <div className="ver-line">
        <Stop id="production" name={same ? `${t('生产')} = ${v.names.main}` : t('生产')} at={v.production} note={v.production_at ? t('每天 {time} 上线').replace('{time}', v.production_at) : undefined} t={t} />
        {same ? null : <Stop id="main" name={v.names.main} at={v.main} note={same === undefined ? undefined : '比生产新'} x={at('ready')} t={t} />}
        <Stop id="test" name={t('测试站')} at={v.test} x={at('queued')} t={t} />
        <Stop id="dev" name={v.names.dev} at={v.dev} t={t} />
        {legs.map((l, i) => (
          <span key={l.id} className={l.id} data-none={l.n ? undefined : true} style={{ left: `${from(i)}%`, width: `${w[i]}%` }}>
            {l.n ? `${l.word} ${l.n}` : l.word}
          </span>
        ))}
      </div>
      <div className="ver-parts">
        {tonight ? <Part id="tonight" name="今晚要上线" cards={v.tonight} t={t} open={open} /> : null}
        {v.ready.length ? <Part id="ready" name={v.auto ? '验过了，自动进 main' : '验过了，还没进 main'} cards={v.ready} t={t} open={open} /> : null}
        <Part id="verifying" name="验收中" cards={v.verifying} t={t} open={open} />
        <Part id="queued" name="排队中" cards={v.queued} t={t} open={open} />
      </div>
    </div>
  );
}
