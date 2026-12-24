// The least free room a disk of this machine may have: what the settings of the cleaning name for its path, and for `/` else
// the floor under which nobody starts.
import { hostname } from 'node:os';
import type { Settings } from '../contract/ports.ts';

export function diskFloor(settings: Settings, machine: string, disk: string, here = hostname()): number | undefined {
  if (machine !== here) return undefined;
  const { disks = [] } = (settings.outside.janitor ?? {}) as { disks?: { path: string; min_free_gb?: number }[] };
  return disks.find((d) => d.path === disk)?.min_free_gb ?? (disk === '/' ? settings.drive.min_disk_gb : undefined);
}
