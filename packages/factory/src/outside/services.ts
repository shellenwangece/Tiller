// Balances, quotas, backups and monitors of the services the factory depends on. Read only. A key goes from its file into
// one request header and nowhere else; an error is a short code and never holds an answer.
import type { EventIn } from '../contract/events.ts';
import { Refused, Source, type Transport } from './net.ts';
import { secret } from './read.ts';
import type { Job } from './reader.ts';
import type { OutsideSettings, ServiceSettings } from './settings.ts';
import { UptimeRobot } from './sites.ts';

export type Metric = { key: string; label: string; kind: 'balance' | 'quota' | 'size' | 'check' | 'monitor'; value: number | null; unit?: string; limit?: number; state?: 'ok' | 'warn' | 'error'; text?: string };
type Obj = Record<string, unknown>;
type Ctx = { s: ServiceSettings; http: Source; key: (role: string) => string; now: number; send?: Transport };

const num = (v: unknown): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n)) throw new Refused('bad_answer');
  return n;
};
const list = (v: unknown): Obj[] => {
  if (!Array.isArray(v)) throw new Refused('bad_answer');
  return v as Obj[];
};
const basic = (user: string, pass: string): Record<string, string> => ({ authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` });
const get = (c: Ctx, url: string, headers: Record<string, string> = { authorization: `Bearer ${c.key('key')}` }): Promise<Obj> => c.http.json<Obj>({ url, headers });

const READ: Record<ServiceSettings['kind'], (c: Ctx, robot?: UptimeRobot) => Promise<Metric[]>> = {
  async deepseek(c) {
    const j = await get(c, 'https://api.deepseek.com/user/balance');
    const all = list(j.balance_infos);
    // one wallet per currency: an empty one is no shortage while another has funds
    const funded = all.filter((i) => num(i.total_balance) > 0);
    const off = j.is_available === false ? { state: 'error' as const, text: 'not available' } : {};
    return (funded.length ? funded : all).map((i) => ({ key: `balance:${i.currency}`, label: `Balance ${i.currency}`, kind: 'balance', value: num(i.total_balance), unit: String(i.currency), ...off }));
  },
  async deepinfra(c) {
    const j = await get(c, 'https://api.deepinfra.com/payment/checklist');
    const stopped = j.suspended === true ? { state: 'error' as const, text: `suspended: ${j.suspend_reason ?? 'unknown'}` } : {};
    // below zero means that there is money
    const out: Metric[] = [{ key: 'balance', label: 'Balance', kind: 'balance', value: -num(j.stripe_balance), unit: 'USD', ...stopped }];
    if (j.recent !== undefined) out.push({ key: 'recent', label: 'Spent since last invoice', kind: 'size', value: num(j.recent), unit: 'USD' });
    return out;
  },
  async twilio(c) {
    const j = await get(c, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(c.key('account'))}/Balance.json`, basic(c.key('sid'), c.key('secret')));
    return [{ key: 'balance', label: 'Balance', kind: 'balance', value: num(j.balance), unit: String(j.currency ?? 'USD') }];
  },
  /** The quota itself comes only with a send, and a read never sends: so the mails of this month are counted. */
  async resend(c) {
    const day = new Date(c.now).toISOString().slice(0, 10);
    let [month, today, after, capped] = [0, 0, '', false];
    for (let page = 0; ; page++) {
      const j = await get(c, `https://api.resend.com/emails?limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      const mails = list(j.data);
      const days = mails.map((m) => {
        const t = Date.parse(String(m.created_at).replace(' ', 'T').replace(/\+00$/, 'Z'));
        if (!Number.isFinite(t)) throw new Refused('bad_answer');
        return new Date(t).toISOString().slice(0, 10);
      });
      month += days.filter((d) => d >= `${day.slice(0, 7)}-01`).length;
      today += days.filter((d) => d === day).length;
      if (j.has_more !== true || !mails.length || days.some((d) => d < `${day.slice(0, 7)}-01`)) break;
      if ((capped = page === 39)) break;
      after = String(mails.at(-1)?.id);
    }
    return [
      { key: 'sent_month', label: 'Mails this month', kind: 'quota', value: month, ...(c.s.quota_limit === undefined ? {} : { limit: c.s.quota_limit }), ...(capped ? { text: 'at least' } : {}) },
      { key: 'sent_today', label: 'Mails today', kind: 'size', value: today },
    ];
  },
  async healthchecks(c) {
    return list((await get(c, 'https://healthchecks.io/api/v3/checks/', { 'x-api-key': c.key('key') })).checks).map((k) => {
      const last = Date.parse(String(k.last_ping));
      const state = k.status === 'up' ? 'ok' : ['grace', 'paused', 'new'].includes(String(k.status)) ? 'warn' : 'error';
      return { key: `check:${k.slug || k.unique_key || k.name}`, label: String(k.name), kind: 'check', value: Number.isFinite(last) ? Math.max(0, Math.floor((c.now - last) / 3_600_000)) : null, unit: 'h', state, text: String(k.status) };
    });
  },
  async uptimerobot(_c, robot) {
    return ((await robot?.monitors()) ?? []).map((m) => {
      const up = UptimeRobot.up(m);
      return { key: `monitor:${m.id}`, label: m.friendly_name, kind: 'monitor', value: up === null ? null : Number(up), state: up ? 'ok' : up === false ? 'error' : 'warn', text: up ? 'up' : up === false ? 'down' : m.status === 0 ? 'paused' : 'not checked' };
    });
  },
  /** The bucket the key is made for: its size, and how old the newest file is, which says whether backups arrive. */
  async b2(c) {
    const a = await get(c, 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account', basic(c.key('key_id'), c.key('key')));
    const st = ((a.apiInfo as Obj | undefined)?.storageApi ?? {}) as Obj;
    if (typeof a.authorizationToken !== 'string' || typeof st.apiUrl !== 'string' || typeof st.bucketId !== 'string') throw new Refused('bad_answer');
    let [bytes, files, newest, next, pages] = [0, 0, 0, '', 0];
    do {
      const j = await get(c, `${st.apiUrl}/b2api/v3/b2_list_file_names?bucketId=${encodeURIComponent(st.bucketId)}&maxFileCount=10000${next ? `&startFileName=${encodeURIComponent(next)}` : ''}`, { authorization: a.authorizationToken });
      for (const f of list(j.files).filter((x) => x.action === 'upload')) {
        bytes += num(f.contentLength ?? 0);
        files++;
        newest = Math.max(newest, num(f.uploadTimestamp ?? 0));
      }
      next = typeof j.nextFileName === 'string' ? j.nextFileName : '';
    } while (next && ++pages < 30);
    const text = next ? { text: 'at least' } : {};
    return [
      { key: 'size', label: 'Bucket size', kind: 'size', value: bytes, unit: 'B', ...text },
      { key: 'files', label: 'Files', kind: 'size', value: files, ...text },
      { key: 'newest', label: 'Newest file', kind: 'check', value: newest || null, unit: 'epoch_ms', state: 'ok', text: newest ? new Date(newest).toISOString() : 'no files' },
    ];
  },
};
const EVERY_MIN: Record<ServiceSettings['kind'], number> = { deepseek: 10, deepinfra: 15, twilio: 30, resend: 30, b2: 360, healthchecks: 5, uptimerobot: 5 };
/** DeepSeek's balance is never older than 15 minutes on screen (REQ-560), so a setting cannot make it slower than the default. */
const everyMin = (s: ServiceSettings): number => (s.kind === 'deepseek' ? Math.min(s.every_min ?? EVERY_MIN.deepseek, EVERY_MIN.deepseek) : (s.every_min ?? EVERY_MIN[s.kind]));

export function serviceJobs(o: OutsideSettings, robot: UptimeRobot | undefined, send?: Transport): Job[] {
  return o.services.map((s) => {
    const every_ms = everyMin(s) * 60_000;
    const http = new Source({ per_hour: 600, ...(send ? { send } : {}) });
    return {
      source: `service:${s.id}`, every_ms: () => every_ms,
      read: async () => {
        const metrics = await READ[s.kind]({ s, http, key: (role) => secret(s.vars[role], s.env_file), now: Date.now() }, robot);
        const out: EventIn[] = [{ kind: 'reading', ref: `service:${s.id}`, data: { ok: true, value: { label: s.label ?? s.id, every_s: every_ms / 1000, metrics } } }];
        // a backup pings its check when it is done, so the last ping is the last backup
        for (const m of s.kind === 'healthchecks' ? metrics : []) {
          const target = o.backups[m.label] ?? o.backups[m.key.slice(6)];
          if (target && m.value !== null) out.push({ kind: 'reading', ref: `backup:${target}`, data: { ok: m.state !== 'error', value: { age_h: m.value } } });
        }
        return out;
      },
    };
  });
}
