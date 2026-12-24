// What the test station of the drawing says under its name: where the next version is on its way there, and how the
// site is. The same words on the cockpit and on the read-only copy.
import type { StationInput } from '@tiller/world';

type T = (zh: string) => string;
type Tag = NonNullable<StationInput['tags']>[number];

/** The daemon's facts about the next deploy of the test site. */
export type TestDeploy = { building?: boolean; deploying?: boolean; built?: boolean; reason?: string; waiting: number };

/** One tag for the deploy; none where nothing is known of it. A built version that is held says so: nothing is stuck. */
export function deployTag(d: TestDeploy | undefined, t: T): Tag | undefined {
  if (!d) return undefined;
  if (d.building) return { text: t('构建中'), state: 'busy' };
  if (d.deploying) return { text: t('部署中'), state: 'busy' };
  if (!d.waiting) return { text: t('已是最新'), state: 'ok' };
  if (d.reason === 'failed_before') return { text: t('部署失败'), state: 'bad' };
  if (d.built) return { text: t('已构建，等发布'), state: 'warn' };
  return { text: d.reason === 'verifier_present' ? t('有人验收，先不发') : t('待发布') };
}

/** p95 and the certificate's days; a reading that is not known is a dash. */
export function healthTags(h: { ok: boolean | null; p95: number | null; tls: number | null }, t: T): Tag[] {
  const state = (bad: boolean, warn: boolean): 'ok' | 'warn' | 'bad' => (bad ? 'bad' : warn ? 'warn' : 'ok');
  return [
    { text: `p95 ${h.p95 === null ? '—' : `${h.p95} ms`}`, ...(h.ok === null ? {} : { state: state(!h.ok, false) }) },
    { text: `TLS ${h.tls === null ? '—' : `${h.tls} ${t('天')}`}`, ...(h.tls === null ? {} : { state: state(h.tls < 7, h.tls < 21) }) },
  ];
}
