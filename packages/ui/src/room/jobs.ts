// The words and facts of the machine room's pictures, the same on the desk and on the phone. It only names what the views say.
import type { FxKind, WorldInput } from '@tiller/world';

const WORDS: Record<FxKind, string> = { test: '测试', typecheck: '类型检查', build: '构建', deploy: '部署', e2e: '端到端测试', lint: '代码检查', other: '其他任务', ai: 'AI 干活', fault: '故障' };

export const fxWords = (t: (s: string) => string): NonNullable<WorldInput['fxWords']> => Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, t(v)]));

export const fxLegend = (t: (s: string) => string): { kind: FxKind; label: string }[] => (Object.keys(WORDS) as FxKind[]).map((kind) => ({ kind, label: t(WORDS[kind]) }));
