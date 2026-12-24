// The home screen's views with every readout unknown (test and screenshot fixture, T-021).
import type { Readout as R, UnknownReason } from '@tiller/protocol';

const U = (unknown: UnknownReason, label?: string): R<never> => ({ unknown, ...(label ? { fix: { label } } : {}) });

export const ALL_UNKNOWN = {
  meta: { factory: { id: 'f', name: 'shop' }, mode: 'observe', machine: 'pc', connected: { repos: [], probes: [], monitors: [] } },
  sessions: { sessions: [], counts: { running: 0, waiting_machine: 0, waiting_you: 0, stalled: 0, ended: 0, unknown: 0 }, running: U('not_connected', '接上 AI 工具') },
  cost: { total: { usd: 0 }, calls: 0, today: U('not_connected', '接上 AI 工具') },
  machines: {
    local: 'pc',
    machines: [
      {
        name: 'pc',
        age_s: U('stale'),
        freshness: 'stale',
        load1: U('stale'),
        cores: U('stale'),
        cpu_pct: U('stale'),
        mem_used_pct: U('stale'),
        mem_avail_gb: U('stale'),
        iowait_pct: U('stale'),
        disks: [{ mount: '/', used_pct: U('stale'), size_gb: U('stale'), free_gb: U('stale') }],
        worst_disk: U('stale'),
      },
    ],
    trends: { load1: [], mem_avail_gb: [], iowait_pct: [] },
  },
  health: {
    envs: [{ name: 'staging', role: 'staging', label: 'staging', ok: U('budget'), version: U('incomplete_origin'), p95_ms: U('budget'), failures_15m: U('parser_failed'), lamps: [] }],
    uptime: U('not_connected'),
    rows: [{ key: 'backup', label: 'backup', status: 'unknown' }],
    attention: { count: 0, names: [] },
  },
};

