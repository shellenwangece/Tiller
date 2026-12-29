// Control-room group "服务与余额" (T-055): one rounded panel per service, one line per readout. Simple and data-driven:
// everything shown comes from the `services` view; this file only formats it.
import type { ServiceRow, ServiceView, ServicesView } from '../views.ts';
import { Readout } from '../readout/Readout.tsx';
import { since } from '../format.ts';

type T = (zh: string) => string;

const bytes = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(0)} KB` : `${n} B`);
const num = (n: number) => n.toLocaleString('en-US');

/** The value of one row as text. A unit is part of the number; a state word comes with the check. */
export function formatRow(r: ServiceRow, t: T): (v: number) => string {
  const more = r.text === 'at least' ? '≥ ' : '';
  if (r.kind === 'balance') return (v) => `${r.unit ?? ''} ${v.toFixed(2)}`.trim();
  if (r.unit === 'B') return (v) => `${more}${bytes(v)}`;
  if (r.unit === 'USD') return (v) => `$${v.toFixed(2)}`;
  if (r.unit === 'h') return (v) => `${t(r.text ?? '')} · ${v} ${t('小时前')}`.trim();
  if (r.kind === 'monitor') return () => t(r.text ?? '');
  return (v) => `${more}${num(v)}`;
}

function Row({ r, t, now, fmt = formatRow(r, t) }: { r: ServiceRow; t: T; now: number; fmt?: (v: number) => string }) {
  return (
    <div className={`sv-row ${r.status}`} data-testid={`svc-row-${r.key}`} title={t(r.label)}>
      <b>
        <Readout r={r.value} fmt={fmt} t={t} now={now} fresh="P900" />
      </b>
    </div>
  );
}

/** A list of checks has no one number: the chip names the first one that is not well, or says that all are. */
export function headline(rows: ServiceRow[], t: T): { row: ServiceRow | undefined; fmt?: (v: number) => string } {
  if (!rows.length || !rows.every((r) => r.kind === 'monitor' || (r.kind === 'check' && r.unit === 'h'))) return { row: rows[0] };
  const bad = rows.find((r) => r.status === 'error') ?? rows.find((r) => r.status !== 'ok');
  return { row: bad ?? rows[0], fmt: () => (bad ? t(bad.label) : t('全部正常')) };
}

/** One chip per service: the name and one headline number. Every other row is in the chip's tooltip. */
function Box({ s, t, now }: { s: ServiceView; t: T; now: number }) {
  const { row: head, fmt } = headline(s.failed ? [] : s.rows, t);
  const rest = s.failed ? [] : s.rows.filter((r) => r !== head);
  const polled = `${t(s.label)} · ${since(s.polled_at, now, t)}`;
  const tip = [polled, ...(s.failed ? [`${t('读取失败')} · ${s.failed.last_ok_at ? `${t('上次成功')} ${since(s.failed.last_ok_at, now, t)}` : t('从未成功')}`] : s.rows.map((r) => `${t(r.label)}: ${r.status}`))].join('\n');
  const worst = rest.some((r) => r.status === 'error') ? 'error' : rest.some((r) => r.status === 'warn') ? 'warn' : '';
  return (
    <div className={`sv ${s.status}${s.failed ? ' failed' : ''}`} data-testid={`svc-${s.id}`} data-status={s.status} title={tip}>
      <h6>
        <i />
        <span>{t(s.label)}</span>
        {s.failed ? <i className="sv-flag error" /> : rest.length > 0 && worst ? <i className={`sv-flag ${worst}`} /> : null}
      </h6>
      {s.failed ? (
        <div className="sv-row unknown sv-fail" data-testid={`svc-fail-${s.id}`}>
          <b>{t('未知')}</b>
          <span>{t('读取失败')} · {s.failed.last_ok_at ? `${t('上次成功')} ${since(s.failed.last_ok_at, now, t)}` : t('从未成功')}</span>
        </div>
      ) : head ? (
        <Row r={head} t={t} now={now} fmt={fmt} />
      ) : (
        <div className="sv-row unknown">
          <b>{t('未知')}</b>
        </div>
      )}
    </div>
  );
}

export function ServicesGroup({ v, t, now }: { v: ServicesView | undefined; t: T; now: number }) {
  return (
    <div className="grp svc-grp" data-testid="services-group">
      <h5>
        <span>{t('服务与余额')}</span>
      </h5>
      <div className="svs">
        {v && v.attention.count > 0 ? (
          <em className="sv-attn warn" data-testid="svc-attention" title={`${v.attention.count} ${t('项要看')}: ${v.attention.names.join(', ')}`}>
            {v.attention.count} {t('项要看')}
          </em>
        ) : null}
        {(v?.services ?? []).map((s) => (
          <Box key={s.id} s={s} t={t} now={now} />
        ))}
        {v && v.services.length === 0 ? <span className="sv-none">{t('未接上')}</span> : null}
      </div>
    </div>
  );
}
