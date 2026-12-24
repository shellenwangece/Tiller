// The state of a release step in words, for the cockpit and the read-only page.
import type { ReleaseJourney } from '../views.ts';

export const STAGE_WORD: Record<ReleaseJourney['stages'][number]['state'], string> = { done: '已过', running: '进行中', failed: '失败', waiting: '等', idle: '没在发', not_connected: '未接上', unknown: '不知道' };
