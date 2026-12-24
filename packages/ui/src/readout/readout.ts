// One readout, three forms (T-021, contract §1): the value; the value with its age once it is older than
// its freshness class allows; unknown with the reason and the step that fixes it once it is too old or was
// never known. Never 0 and never an old value shown as current. Formatting only: no number is computed
// from a readout's value here.
import type { Readout, SetupStep, UnknownReason } from '@tiller/protocol';

/** Freshness classes of the UI contract §1. E, E+T: current with the log. S10: samples. P*: gateway polls. */
export type Fresh = 'E' | 'S10' | 'P30' | 'P120' | 'P900';

/** Seconds after which a value shows its age, and after which it is unknown (stale). */
export const LIMITS: Record<Fresh, { age_s: number; unknown_s: number } | null> = {
  E: null,
  S10: { age_s: 30, unknown_s: 180 },
  P30: { age_s: 90, unknown_s: 300 },
  P120: { age_s: 360, unknown_s: 1200 },
  P900: { age_s: 2700, unknown_s: 9000 },
};

/** A number prints its own age only when it is older than this; younger ages live in the card header and the tooltip. */
export const NOTE_AFTER_S = 300;

/** Why a readout is unknown: the data reasons, plus "connecting" before the page has the view at all. */
export type Reason = UnknownReason | 'connecting';
export type Form<T> = { form: 'value'; v: T } | { form: 'aged'; v: T; age_s: number } | { form: 'unknown'; reason: Reason; fix?: SetupStep };

export function formOf<T>(r: Readout<T> | undefined, fresh: Fresh, nowMs: number): Form<T> {
  if (!r) return { form: 'unknown', reason: 'connecting' };
  if ('unknown' in r) return { form: 'unknown', reason: r.unknown, ...(r.fix ? { fix: r.fix } : {}) };
  const lim = LIMITS[fresh];
  if (!lim) return { form: 'value', v: r.v };
  const age = Math.max(0, (nowMs - Date.parse(r.at)) / 1000);
  if (age > lim.unknown_s) return { form: 'unknown', reason: 'stale' };
  if (age > lim.age_s) return { form: 'aged', v: r.v, age_s: age };
  return { form: 'value', v: r.v };
}

/** Text of each reason (Chinese key; English in i18n). */
export const REASON_TEXT: Record<Reason, string> = {
  connecting: '正在连接',
  not_connected: '未接上',
  not_supported: '不支持',
  stale: '过时',
  no_data_yet: '还没有数据',
  parser_failed: '解析失败',
  budget: '超出预算',
  incomplete_origin: '来源有缺口',
  out_of_view: '看不到',
};
