// The daily report page (REQ-281, D-U59): facts and numbers only. Items done, counts per kind and per line, worker
// hours, the station that held items longest. No generated sentence. "Save image" draws the same facts to a PNG.
import { useEffect, useState } from 'react';
import { known } from '../format.ts';
import { Btn, Overlay, q, type T } from '../kit.tsx';
import { getJson, pageProject } from '../stream.ts';
import type { DailyReport } from '../views.ts';
import './report.css';

/** The report's lines as drawn on the image: the page and the image show the same facts. */
function reportLines(r: DailyReport, t: T): { head: string; rows: [string, string][]; items: string[] } {
  const kv = (m: Record<string, number>) => Object.entries(m).map(([k, v]) => `${k} ${v}`).join(' · ') || '—';
  return {
    head: `${t('日报')} ${r.date}`,
    rows: [
      [t('完成'), String(r.done.count)],
      [t('按类型'), kv(r.done.by_kind)],
      [t('按产线'), kv(r.done.by_line)],
      [t('返工过的'), String(r.sent_back)],
      [t('开工的'), String(r.started)],
      [t('AI 工作'), known(r.ai_hours) ? `${r.ai_hours.v} ${t('小时')}` : '—'],
      ...r.bottleneck.map((b): [string, string] => [`${t('最堵')} ${b.line}`, `${b.station} · ${b.minutes} ${t('分')}`]),
    ],
    items: r.done.items.map((i) => `${i.key}  ${i.title}`),
  };
}

/** Draw the report to a canvas and return it as a PNG blob: the facts, then the first 40 items. */
function reportImage(r: DailyReport, t: T): Promise<Blob | null> {
  const L = reportLines(r, t);
  const items = L.items.slice(0, 40);
  const more = L.items.length - items.length;
  const W = 900;
  const H = 200 + L.rows.length * 30 + items.length * 24 + (more ? 30 : 0);
  const cv = document.createElement('canvas');
  cv.width = W * 2;
  cv.height = H * 2;
  const c = cv.getContext('2d') as CanvasRenderingContext2D;
  c.scale(2, 2);
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, W, H);
  const write = (text: string, x: number, y: number, font: string, color = '#161b29') => {
    c.font = `${font} system-ui, sans-serif`;
    c.fillStyle = color;
    c.fillText(text, x, y);
  };
  write(L.head, 32, 52, '700 26px');
  L.rows.forEach(([k, v], i) => (write(k, 32, 100 + i * 30, '15px', '#6b7388'), write(v, 220, 100 + i * 30, '15px')));
  const y = 124 + L.rows.length * 30;
  items.forEach((l, i) => write(l.length > 90 ? `${l.slice(0, 89)}…` : l, 32, y + i * 24, '14px'));
  if (more) write(`+${more}`, 32, y + items.length * 24, '14px', '#6b7388');
  return new Promise((res) => cv.toBlob(res, 'image/png'));
}

export function Report({ t, factory, days, close, back }: { t: T; factory: string; days: string[]; close: () => void; back: () => void }) {
  const [day, setDay] = useState(days.at(-1) ?? '');
  const [r, setR] = useState<DailyReport>();
  useEffect(() => {
    let live = true;
    const project = pageProject();
    void getJson<DailyReport>(`/api/report/daily${q(factory)}&date=${day}${project ? `&project=${encodeURIComponent(project)}` : ''}`).then((x) => live && setR(x));
    return () => {
      live = false;
    };
  }, [factory, day]);
  const save = async () => {
    if (!r) return;
    const b = await reportImage(r, t);
    if (!b) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = `daily-${r.date}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const L = r ? reportLines(r, t) : undefined;
  return (
    <Overlay t={t} cls="rp" testid="daily-report" close={close}>
      <div className="ov-h">
        <button className="back" onClick={back}>
          ‹ {t('效率')}
        </button>
        <h2>{t('日报')}</h2>
        <select data-testid="report-day" value={day} onChange={(e) => setDay(e.target.value)}>
          {[...days].reverse().map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <Btn go id="report-image" disabled={!r} onClick={() => void save()}>
          {t('存成图片')}
        </Btn>
      </div>
      {L && r ? (
        <div className="rp-body">
          <div className="rp-facts" data-testid="report-facts">
            {L.rows.map(([k, v]) => (
              <div key={k}>
                <span>{k}</span>
                <b>{v}</b>
              </div>
            ))}
          </div>
          <div className="rp-items" data-testid="report-items">
            {r.done.items.map((i) => (
              <div key={i.key}>
                <b>{i.key}</b>
                <span>{i.title}</span>
                <small>{i.kind ?? ''}</small>
              </div>
            ))}
            {r.done.items.length === 0 ? <div className="rp-none">—</div> : null}
          </div>
        </div>
      ) : (
        <div className="rp-none">{t('还没有数据')}</div>
      )}
    </Overlay>
  );
}
