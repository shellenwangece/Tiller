// The page's only connection: one EventSource to its own daemon (contract §5). The daemon sends a
// snapshot, then JSON Patches per view; the browser resumes with Last-Event-ID on its own; what it gives up on is opened again here. No polling.
import { applyPatch, type StreamPatch, type StreamSnapshot } from '@tiller/protocol';

export type Views = Record<string, unknown>;
export type StreamState = { views: Views; connected: boolean; rev: number };

const RETRY_MS = 2000;
const signedOut = async (): Promise<boolean> => {
  try {
    const r = await fetch('/api/session', { cache: 'no-store' });
    return r.ok && ((await r.json()) as { signed_in?: unknown }).signed_in === false;
  } catch {
    return false;
  }
};

/** The project the page shows (`?project=`); none: all of them. */
export const pageProject = (): string | null => (typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('project'));
/** The switch shows this many projects side by side; with more it is a drop-down list. */
export const SIDE_BY_SIDE = 4;
/** Without a name: all of them. */
export function openProject(name?: string): void {
  const q = new URLSearchParams(location.search);
  if (name) q.set('project', name);
  else q.delete('project');
  location.search = q.toString();
}
/** A view of a project comes as `flow@Tiller`; the page knows it as `flow`. */
const plain = (view: string): string => view.split('@')[0] as string;

export function openStream(views: string[], onChange: (s: StreamState) => void, factory?: string, path = '/api/stream'): () => void {
  const q = new URLSearchParams({ views: views.join(',') });
  if (factory) q.set('factory', factory);
  const project = pageProject();
  if (project) q.set('project', project);
  let es: EventSource;
  let again: ReturnType<typeof setTimeout> | undefined;
  let state: StreamState = { views: {}, connected: false, rev: 0 };
  const emit = (next: StreamState) => {
    state = next;
    onChange(state);
  };
  const open = () => {
    es = new EventSource(`${path}?${q}`);
    es.addEventListener('snapshot', (e) => {
      const s = JSON.parse((e as MessageEvent<string>).data) as StreamSnapshot;
      emit({ views: Object.fromEntries(Object.entries(s.views).map(([k, v]) => [plain(k), v])), connected: true, rev: s.rev });
    });
    es.addEventListener('patch', (e) => {
      const p = JSON.parse((e as MessageEvent<string>).data) as StreamPatch;
      const v = plain(p.view);
      emit({ views: { ...state.views, [v]: applyPatch(state.views[v], p.ops) }, connected: true, rev: p.rev });
    });
    es.onopen = () => emit({ ...state, connected: true });
    es.onerror = () => {
      emit({ ...state, connected: false });
      // the browser tries again after a lost connection, but gives up for good on an answer that is no stream: what a
      // daemon says while it starts, or to a browser that is signed out
      if (es.readyState === EventSource.CLOSED) again = setTimeout(() => void retry(), RETRY_MS);
    };
  };
  const retry = async () => {
    const mine = again;
    // signed out: the same address now shows how to sign in
    if (path === '/api/stream' && (await signedOut())) return location.reload();
    if (again === mine) open();
  };
  open();
  return () => {
    clearTimeout(again);
    again = undefined;
    es.close();
  };
}

const SENDS = 'button, [role=switch]';
/** Commands on their way, by the button that sent them. */
const underway = new Map<Element, number>();
let guarded = false;
/**
 * The daemon answers a command when it is on the disk: mostly at once, on a busy disk after seconds. Until then the button that
 * was pressed takes no second press, and from half a second on it says so (`data-saving`, worded in c34.css).
 */
async function underWay<V>(work: () => Promise<V>): Promise<V> {
  const at = typeof window === 'undefined' ? undefined : window.event?.target;
  const el = at instanceof Element ? at.closest(SENDS) : null;
  if (!el) return work();
  if (!guarded) {
    guarded = true;
    addEventListener('click', (e) => e.target instanceof Element && underway.has(e.target.closest(SENDS) as Element) && (e.preventDefault(), e.stopPropagation()), true);
  }
  underway.set(el, (underway.get(el) ?? 0) + 1);
  const late = setTimeout(() => el.setAttribute('data-saving', ''), 500);
  try {
    return await work();
  } finally {
    clearTimeout(late);
    const left = (underway.get(el) ?? 1) - 1;
    if (left) underway.set(el, left);
    else {
      underway.delete(el);
      el.removeAttribute('data-saving');
    }
  }
}
const send = (path: `/api/${string}`, body: unknown, o: RequestInit = {}) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...o });

/** A person's command to the page's own daemon (same origin, session cookie), sent also when the page is left. Resolves to the HTTP status. */
export const command = async (path: `/api/${string}`, body: unknown): Promise<number> => (await underWay(() => send(path, body, { keepalive: true }))).status;

/**
 * A command from a decision card. A network failure is reported as such, so the card keeps what the person
 * chose and typed and retries with the same idempotency key (the daemon stores one fact per key). `doubt`: the
 * daemon broke off after it had begun to store.
 */
export type Sent<B> = { kind: 'ok'; body: B } | { kind: 'refused'; status: number; body: Record<string, unknown> } | { kind: 'failed'; doubt?: true };
/** Why a command has no answer to show, in words (Chinese key; English in i18n). */
export const failWord = (r: { doubt?: true }): string => (r.doubt ? '可能已经存下了，先看一眼再试' : '连不上 Tiller 服务');

export const post = <B>(path: `/api/${string}`, body: unknown): Promise<Sent<B>> =>
  underWay(async () => {
    try {
      const r = await send(path, body);
      // an empty or non-JSON answer: the status says enough
      const b = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (r.status >= 500) return b.code === 'in_doubt' ? { kind: 'failed', doubt: true } : { kind: 'failed' };
      return r.ok ? { kind: 'ok', body: b as B } : { kind: 'refused', status: r.status, body: b };
    } catch {
      return { kind: 'failed' };
    }
  });

/** A GET of one of the daemon's read endpoints (same origin); undefined when it is not there or unreachable. */
export async function getJson<B>(path: `/api/${string}`): Promise<B | undefined> {
  try {
    const r = await fetch(path);
    return r.ok ? ((await r.json()) as B) : undefined;
  } catch {
    return undefined;
  }
}
