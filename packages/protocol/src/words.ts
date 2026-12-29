// The one word of a card: the list it stands in. Every page, the phone, the ticket, `tiller status` and cards.json say
// these and no others.
export const CARD_WORD = {
  ai: {zh: 'AI 在做', en: 'Agent working' },
  machine: { zh: '等时间', en: 'Scheduled' },
  queued: { zh: '排队', en: 'Queued' },
  ci: { zh: '等 CI', en: 'Waiting for CI' },
  merge: { zh: '等合并', en: 'Waiting to merge' },
  deploy: { zh: '等测试站', en: 'Waiting for test site' },
  ship: { zh: '等发版', en: 'Waiting for release' },
  step: { zh: '等条件', en: 'Blocked' },
  stuck: { zh: '待协调', en: 'Needs coordinator' },
  parked: { zh: '搁置', en: 'On hold' },
  you: { zh: '等你', en: 'Needs you' },
  outside: { zh: '等外面的人', en: 'Waiting on external' },
  none: { zh: '没人管', en: 'Unassigned' },
  backlog: { zh: '待开工', en: 'Backlog' },
  release: { zh: '待上线', en: 'To go live' },
  done: { zh: '已完成', en: 'Done' },
} as const;

export type Shown = keyof typeof CARD_WORD;
