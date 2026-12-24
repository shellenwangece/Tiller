// JSON Patch (RFC 6902, the add / remove / replace subset) for the view stream (contract §5).
// `diff` makes the ops the daemon sends; `applyPatch` is what a page runs. Pure, shared by both ends.

export type PatchOp = { op: 'add' | 'replace'; path: string; value: unknown } | { op: 'remove'; path: string };

const esc = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');
const unesc = (k: string) => k.replace(/~1/g, '/').replace(/~0/g, '~');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Ops that turn `a` into `b`. Arrays of different length are replaced whole (simple, and views keep them short). */
export function diff(a: unknown, b: unknown, path = ''): PatchOp[] {
  if (a === b) return [];
  if (isObj(a) && isObj(b)) {
    const ops: PatchOp[] = [];
    for (const k of Object.keys(a)) if (!(k in b)) ops.push({ op: 'remove', path: `${path}/${esc(k)}` });
    for (const k of Object.keys(b)) {
      if (!(k in a)) ops.push({ op: 'add', path: `${path}/${esc(k)}`, value: b[k] });
      else ops.push(...diff(a[k], b[k], `${path}/${esc(k)}`));
    }
    return ops;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    const ops: PatchOp[] = [];
    for (let i = 0; i < a.length; i++) ops.push(...diff(a[i], b[i], `${path}/${i}`));
    return ops;
  }
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return [];
  return [{ op: 'replace', path, value: b }];
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** Apply ops to a copy of `doc`. Throws on a path that does not exist (the stream then asks for a snapshot). */
export function applyPatch<T>(doc: T, ops: PatchOp[]): T {
  let root: unknown = clone(doc);
  for (const op of ops) {
    if (op.path === '') {
      if (op.op === 'remove') throw new Error('cannot remove the root');
      root = clone(op.value);
      continue;
    }
    const parts = op.path.slice(1).split('/').map(unesc);
    const last = parts.pop() as string;
    let parent: unknown = root;
    for (const p of parts) {
      parent = Array.isArray(parent) ? parent[Number(p)] : isObj(parent) ? parent[p] : undefined;
      if (parent === undefined) throw new Error(`patch path not found: ${op.path}`);
    }
    if (Array.isArray(parent)) {
      const i = last === '-' ? parent.length : Number(last);
      if (op.op === 'remove') parent.splice(i, 1);
      else if (op.op === 'add') parent.splice(i, 0, clone(op.value));
      else parent[i] = clone(op.value);
    } else if (isObj(parent)) {
      if (op.op === 'remove') delete parent[last];
      else parent[last] = clone(op.value);
    } else throw new Error(`patch path not found: ${op.path}`);
  }
  return root as T;
}

/** Stream frames (contract §5). Event id = "<epoch>.<rev>": another epoch (a daemon restart) means a snapshot. */
export type StreamSnapshot = { epoch: string; rev: number; views: Record<string, unknown> };
export type StreamPatch = { rev: number; view: string; ops: PatchOp[] };
