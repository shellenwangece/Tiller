// Names and units of the efficiency tiles, for the efficiency page and the phone page.
import type { Tile, TileId } from '../views.ts';

type T = (zh: string) => string;

export const TILE_LABEL: Record<TileId, string> = {
  concurrency: '同时干活的 AI',
  idle_benches: '空位且有活可派',
  idle_minutes: '有空位没派活的分钟',
  unacked_alerts: '没人确认的告警',
  skipped_steps: '跳步（没验收就完成）',
  disk_free_gb: '磁盘剩余',
  docker_cache_gb: 'docker 构建缓存',
  stale_temp_dirs: '没清掉的临时目录',
  ci_duration: '检查耗时',
  deploy_duration: '部署耗时',
  merge_to_live: '合并到上线',
  first_push_pass: '首推通过率',
  rework: '返工率',
  verify_first_pass: '验收一次过',
  throughput: '吞吐 / 天',
  lead_time: '交付周期',
};

/** A duration in seconds or minutes as text. */
export function dur(unit: Tile['unit'], v: number, t: T): string {
  const s = unit === 's' ? v : v * 60;
  if (s < 120) return `${Math.round(s)} ${t('秒')}`;
  if (s < 7200) return `${Math.round(s / 60)} ${t('分')}`;
  return `${(s / 3600).toFixed(1)} ${t('小时')}`;
}
export function fmtTile(tile: Pick<Tile, 'unit'>, v: number, t: T): string {
  if (tile.unit === 's' || tile.unit === 'min') return dur(tile.unit, v, t);
  if (tile.unit === 'pct') return `${v}%`;
  if (tile.unit === 'per_day') return `${v} ${t('件/天')}`;
  if (tile.unit === 'gb') return `${v} GB`;
  return String(v);
}
