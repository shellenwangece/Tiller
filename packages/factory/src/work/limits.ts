// The free space of a disk, for the dispatcher and for a start. How many may work, and why no more: state/decide.ts.
import { statfsSync } from 'node:fs';

/** 0 when the folder is not there, or nearly out of file entries: then no worktree fits, however many bytes are free. */
export function freeGb(path: string): number {
  try {
    const s = statfsSync(path);
    if (s.files > 0 && s.ffree < s.files / 100) return 0;
    return (s.bavail * s.bsize) / 2 ** 30;
  } catch {
    return 0;
  }
}
