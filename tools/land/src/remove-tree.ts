// Removes a tree, read-only parts (git objects at 444/555) included. Plain node loads it, without an install.
import { chmod, lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Open every directory of the tree for writing, without following links. */
async function open(p: string): Promise<void> {
  let st;
  try {
    st = await lstat(p);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) return;
  try {
    await chmod(p, 0o700);
  } catch {
    // not ours or gone
  }
  if (st.isDirectory()) {
    let names: string[] = [];
    try {
      names = await readdir(p);
    } catch {
      return;
    }
    for (const n of names) await open(join(p, n));
  }
}

/** Remove a tree; on a permission error open it up (chmod -R u+rwX) and try again. */
export async function removeTree(dir: string): Promise<boolean> {
  try {
    await rm(dir, { recursive: true, force: true });
    return true;
  } catch {
    await open(dir);
    try {
      await rm(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }
}
