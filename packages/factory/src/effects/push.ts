import type { Doer } from '../contract/ports.ts';

/** One push to the owner's phone through ntfy. The address is a secret: it stands in no error and in no log. */
export const pushDoer = (url: string | undefined, send: typeof fetch = fetch): Doer => async ({ title, text }) => {
  if (!url) throw new Error('no address to push to (TILLER_NTFY_URL)');
  let status: number;
  try {
    const headers = { Title: String(title).replace(/[^\x20-\x7e]/g, '?').slice(0, 120), Priority: 'high', 'Content-Type': 'text/plain; charset=utf-8' };
    status = (await send(url, { method: 'POST', headers, body: String(text).slice(0, 1000), signal: AbortSignal.timeout(20_000) })).status;
  } catch (e) {
    throw new Error(`ntfy did not take it (${e instanceof Error ? e.name : 'error'})`);
  }
  if (status < 200 || status > 299) throw new Error(`ntfy answered ${status}`);
  return {};
};
