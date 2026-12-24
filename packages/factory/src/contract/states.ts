// A merged card of which git holds commits in no merge yet is 在做, also between two turns of its worker: no verifier starts on a part
// (decided 12-23). When nobody holds the card then, the label `more_to_merge` says why it stands there.
// A card a person put on hold is 待开工 with the label `on_hold`, whatever branch or open pull request it has: a hold wins over
// unmerged work; a builder already at work goes on. The hold ends when it is released, a builder began after it, or work that began
// after it was merged. No answer ends it. A card that is merged whole keeps its state; no verifier starts on it.
// The words for a card. The states are decided in state/states.sql and nowhere else; the names are those of tools/truth.

export const STATES = ['to_start', 'working', 'to_merge', 'to_verify', 'to_release', 'done'] as const;
/** `dropped` is no state on the board: the card left it. */
export type State = (typeof STATES)[number] | 'dropped';
/** The steps of a card's way, as the track of its page draws them. No step is a card's word: that is its list (`CARD_WORD`). */
export const STEP_NAMES: Record<State, string> = { to_start: '开工', working: '开发', to_merge: '合并', to_verify: '验收', to_release: '放行', done: '完成', dropped: '已放弃' };

/** What the page writes beside a state. `about` in the view says what it is about: a time, a card, a question, a number. */
/** `answered`: the person's word is there and the coordinator has not settled it yet (a `message` of kind `done` that answers `answer:<question>`). It may be a no, so nobody starts. */
export const LABELS = ['no_verify', 'stuck', 'verifying', 'needs_test_site', 'asked_you', 'answered', 'not_before', 'waits_for_person', 'after', 'on_hold', 'refused', 'by_hand', 'more_to_merge', 'failed_often', 'needs_production', 'needs_backmerge', 'at_gate', 'facts_conflict'] as const;
export type Label = { card: string; label: (typeof LABELS)[number]; about: string };

/** A row of the view `card`. SQLite has no booleans: 0 or 1. */
export type CardRow = {
  card: string;
  state: State;
  created: string;
  round: number;
  /** Position in the log where the present round starts, '' in the first one. */
  start: string;
  verify: string;
  merges: number;
  on_test: 0 | 1 | null;
  in_production: 0 | 1 | null;
  accepted: 0 | 1;
  /** One of its merges went straight to production's branch; `owes`: the branch of the work does not have it back yet. */
  hot: 0 | 1;
  owes: 0 | 1;
  builds: number;
  /** Failed verdicts in a row; from two on the card waits for the coordinator. */
  fails: number;
  verifying_since: string | null;
};
export type QueueRow = { card: string; role: 'build' | 'verify'; priority: string; goal_rank: number; created: string };
/** A row of the view `merged`: one merge of the card's present round. */
export type MergeRow = { card: string; ref: string; repo: string; merge_sha: string; at: string; on_test: 0 | 1; in_production: 0 | 1 };
