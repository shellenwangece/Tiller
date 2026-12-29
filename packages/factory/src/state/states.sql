-- The six states, the labels and the queue, as views on `event`. This file is the only place that decides a state.
-- They are temporary views: a changed rule needs no migration. In SQLite a bare column beside max() comes from that row.
-- `any_...` is a rule, `now_...` a copy of what it gives, with indexes. The pages, rounds and rules look into these many times after
-- every event, and a view is worked out anew at each look. log.ts makes a copy again when a query needs it and something it rests on
-- happened; the plain name (`field`, `pull`, `lease`) reads the copy.

CREATE TEMP VIEW any_field AS
  SELECT card, ref AS name, data ->> 'value' AS value, max(pos) AS pos FROM event WHERE kind = 'field' GROUP BY card, ref;
CREATE TEMP TABLE now_field AS SELECT * FROM any_field WHERE 0;
CREATE UNIQUE INDEX temp.now_field_card ON now_field (card, name);
CREATE INDEX temp.now_field_name ON now_field (name, value);
CREATE TEMP VIEW field AS SELECT * FROM now_field;

CREATE TEMP VIEW repo AS
  SELECT substr(ref, 6) AS repo, data -> 'value' ->> 'local' AS local, data -> 'value' ->> 'production' AS production,
         data -> 'value' ->> 'test_site' AS test_site, data -> 'value' ->> 'land' AS land, data ->> '$.value.hotfix.base' AS hot_base, data ->> '$.value.hotfix.branch' AS hot_branch, max(pos) AS pos
  FROM event WHERE kind = 'setting' AND ref LIKE 'repo:%' GROUP BY ref;

-- Every turn of work.
CREATE TEMP VIEW any_lease AS
  SELECT g.card, g.ref AS attempt, g.pos, g.at, g.data ->> 'role' AS role, g.data ->> 'by' AS by, g.data ->> 'worktree' AS worktree,
         e.pos AS end_pos, e.at AS end_at, e.data ->> 'how' AS how,
         coalesce(e.data ->> 'no_code', 0) AS no_code
  -- the first end after it: an agent of the coordinator has one name for all its turns
  FROM event g LEFT JOIN event e ON e.pos = (SELECT min(x.pos) FROM event x WHERE x.kind = 'lease_end' AND x.card = g.card AND x.ref = g.ref AND x.pos > g.pos) WHERE g.kind = 'lease';
CREATE TEMP TABLE now_lease AS SELECT * FROM any_lease WHERE 0;
CREATE INDEX temp.now_lease_card ON now_lease (card);
CREATE INDEX temp.now_lease_open ON now_lease (end_pos, card);
CREATE INDEX temp.now_lease_attempt ON now_lease (attempt);
CREATE TEMP VIEW lease AS SELECT * FROM now_lease;

-- Each pull request as it was last seen. `head_pos`: when its newest commit was first seen.
-- Looks of one moment (`at`) have no order of arrival. A merge is never taken back, so it came after whatever else was seen then.
-- Then the version their source gave (`source_rev`): an older one is no dispute. Nothing else orders them: `disputed`, when they
-- differ, and then one of them is shown, the same whichever came first.
CREATE TEMP VIEW any_pull AS
  SELECT l.ref, l.disputed, l.data ->> 'repo' AS repo, l.data ->> 'state' AS state, l.data ->> 'head' AS head, l.data ->> 'merge' AS merge_sha,
    l.data ->> 'checks' AS checks, l.data ->> 'off_site' AS off_site, l.data ->> 'conflict' AS conflict, l.data -> 'held' AS held, l.data -> 'cards' AS cards, l.pos, l.at, l.data ->> 'base' AS base, l.data ->> 'branch' AS branch,
    (SELECT min(h.pos) FROM event h WHERE h.kind = 'pull' AND h.ref = l.ref AND h.data ->> 'head' = l.data ->> 'head') AS head_pos,
    (SELECT min(h.pos) FROM event h WHERE h.kind = 'pull' AND h.ref = l.ref AND h.data ->> 'merge' = l.data ->> 'merge') AS merged_pos,
    (SELECT min(h.at) FROM event h WHERE h.kind = 'pull' AND h.ref = l.ref AND h.data ->> 'merge' = l.data ->> 'merge') AS merged_at,
    (SELECT r.data ->> 'ok' FROM event r WHERE r.kind = 'review' AND r.ref = l.ref AND r.data ->> 'head' = l.data ->> 'head'
     ORDER BY r.pos DESC LIMIT 1) AS review_ok
  FROM (SELECT w.ref, w.data, w.at, w.pos,
      (SELECT count(DISTINCT iif(x.data ->> 'state' = 'merged', coalesce(x.data ->> 'merge', ''), x.data)) > 1 FROM event x
        WHERE x.kind = 'pull' AND x.ref = w.ref AND x.pos >= w.at AND (x.data ->> 'state' = 'merged' OR w.data ->> 'state' <> 'merged')
          AND NOT coalesce(x.source_rev < w.source_rev, 0)) AS disputed
    -- a `pos` begins with its `at`: from the newest `at` on are the looks of that moment
    FROM (SELECT ref, at, max(pos) FROM event WHERE kind = 'pull' GROUP BY ref) m
    JOIN event w ON w.pos = (SELECT x.pos FROM event x WHERE x.kind = 'pull' AND x.ref = m.ref AND x.pos >= m.at
      ORDER BY x.data ->> 'state' = 'merged' DESC, x.source_rev DESC, x.data DESC, x.pos LIMIT 1)) l;
CREATE TEMP TABLE now_pr AS SELECT * FROM any_pull WHERE 0;
CREATE UNIQUE INDEX temp.now_pr_ref ON now_pr (ref);
CREATE INDEX temp.now_pr_state ON now_pr (repo, state);
CREATE TEMP VIEW pull AS SELECT * FROM now_pr;

-- Whose pull request it is: the names in its branch and title, unless a link says otherwise.
CREATE TEMP VIEW any_link AS
  SELECT card, ref, data ->> 'on' AS "on", max(pos) AS pos FROM event WHERE kind = 'link' GROUP BY card, ref;
CREATE TEMP TABLE now_link AS SELECT * FROM any_link WHERE 0;
CREATE UNIQUE INDEX temp.now_link_card ON now_link (card, ref);
CREATE TEMP VIEW link AS SELECT * FROM now_link;
CREATE TEMP VIEW any_card_pull AS
  SELECT n.value AS card, p.* FROM pull p, json_each(p.cards) n
    WHERE NOT EXISTS (SELECT 1 FROM link l WHERE l.card = n.value AND l.ref = p.ref AND l."on" = 0)
  UNION
  SELECT l.card, p.* FROM link l JOIN pull p ON p.ref = l.ref WHERE l."on" = 1;
CREATE TEMP TABLE now_card_pull AS SELECT * FROM any_card_pull WHERE 0;
CREATE INDEX temp.now_card_pull_card ON now_card_pull (card);
CREATE INDEX temp.now_card_pull_ref ON now_card_pull (ref);
CREATE INDEX temp.now_card_pull_merge ON now_card_pull (merge_sha);
CREATE TEMP VIEW card_pull AS SELECT * FROM now_card_pull;

CREATE TEMP VIEW any_arrived AS
  SELECT ref AS env, data ->> 'merge' AS merge_sha, min(at) AS at FROM event WHERE kind = 'arrived' GROUP BY 1, 2;
CREATE TEMP TABLE now_arrived AS SELECT * FROM any_arrived WHERE 0;
CREATE INDEX temp.now_arrived_merge ON now_arrived (merge_sha, env);
CREATE TEMP VIEW arrived AS SELECT * FROM now_arrived;
-- What the version that runs there now holds. `arrived` is what ran there once: a rollback or another deploy can take a merge
-- away again. An environment of which no version was ever read has only that.
CREATE TEMP VIEW any_runs AS
  SELECT a.ref AS env, a.data ->> 'repo' AS repo, a.data ->> 'merge' AS merge_sha FROM event a WHERE a.kind = 'arrived'
    AND a.data ->> 'build' = coalesce((SELECT b.data ->> 'sha' FROM event b WHERE b.kind = 'build' AND b.ref = a.ref AND b.data ->> 'repo' = a.data ->> 'repo' ORDER BY b.pos DESC LIMIT 1), a.data ->> 'build');
CREATE TEMP TABLE now_runs AS SELECT * FROM any_runs WHERE 0;
CREATE INDEX temp.now_runs_merge ON now_runs (merge_sha, env);
CREATE TEMP VIEW runs_now AS SELECT * FROM now_runs;

-- Branches that hold commits in no merge yet, and since when. ref: `repo:branch`. After a squash merge the commits are not in
-- the base, and the last look at the branch can be older than the merge: a head that a pull request merged holds nothing.
CREATE TEMP VIEW unmerged AS
  SELECT n.value AS card, b.ref, b.pos,
    (SELECT min(x.at) FROM event x WHERE x.kind = 'branch' AND x.ref = b.ref AND x.pos > coalesce((SELECT max(y.pos) FROM event y WHERE y.kind = 'branch' AND y.ref = b.ref AND NOT y.data ->> 'unmerged'), '')) AS since
  FROM (SELECT ref, data, max(pos) AS pos FROM event WHERE kind = 'branch' GROUP BY ref) b, json_each(b.data, '$.cards') n WHERE b.data ->> 'unmerged'
    AND (b.data ->> 'repo', b.data ->> 'head') NOT IN (SELECT data ->> 'repo', data ->> 'head' FROM event WHERE kind = 'pull' AND data ->> 'state' = 'merged');

-- A round starts when a person sends the card back or a verdict has a failed clause.
CREATE TEMP VIEW round AS
  SELECT c.card, min(c.at) AS created, c.data ->> 'kind' AS kind,
    coalesce((SELECT max(pos) FROM event b WHERE b.card = c.card AND (b.kind = 'sent_back' OR b.kind = 'verdict' AND b.data ->> 'pass' = 0)), '') AS start,
    1 + (SELECT count(*) FROM event b WHERE b.card = c.card AND (b.kind = 'sent_back' OR b.kind = 'verdict' AND b.data ->> 'pass' = 0)) AS n
  FROM event c WHERE c.kind = 'card' GROUP BY c.card;

-- Hotfixes: pull requests straight into the branch of production, of a repository that works on another. A release PR is not one.
CREATE TEMP VIEW hot AS SELECT p.ref FROM pull p JOIN repo s ON s.repo = p.repo AND p.base = s.hot_branch
  WHERE p.branch NOT LIKE 'release/%' AND p.branch <> s.hot_base;
-- What brings a hotfix back is no card's own work: it would ask for a new verdict.
CREATE TEMP VIEW own_pull AS SELECT p.* FROM card_pull p WHERE NOT EXISTS (SELECT 1 FROM repo s WHERE s.repo = p.repo AND p.base = s.hot_base
  AND (p.branch = s.hot_branch OR p.branch LIKE '%backmerge%' OR p.branch LIKE '%back-merge%'));

CREATE TEMP TABLE moved (card TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TEMP TABLE now_pull AS SELECT * FROM own_pull WHERE 0;
CREATE INDEX temp.now_pull_card ON now_pull (card);
-- Every merge of a card, with what it still has to reach. `now`: of the present round, and not older than the card. `deploy` = none on the card lifts the test site.
-- A hotfix is checked on production, not on the test site, and `owes`: the branch of the work does not have it back yet. It has
-- when a build of `base:repo` holds it, or a pull request from production's branch was merged there after it.
CREATE TEMP VIEW any_merge AS
  SELECT r.card, p.ref, p.repo, p.merge_sha, p.merged_at AS at, p.merged_pos AS pos, p.merged_pos > max(r.start, r.created) AS now,
    CASE WHEN s.production IS NULL THEN 1 ELSE EXISTS (SELECT 1 FROM arrived a WHERE a.env = s.production AND a.merge_sha = p.merge_sha) END AS in_production,
    CASE WHEN p.ref IN (SELECT ref FROM hot) THEN EXISTS (SELECT 1 FROM runs_now a WHERE a.env = s.production AND a.merge_sha = p.merge_sha)
      WHEN s.test_site IS NULL OR EXISTS (SELECT 1 FROM field f WHERE f.card = r.card AND f.name = 'deploy' AND f.value = 'none') OR p.off_site = 1 THEN 1
      ELSE EXISTS (SELECT 1 FROM runs_now a WHERE a.env = s.test_site AND a.merge_sha = p.merge_sha) END AS on_test,
    p.ref IN (SELECT ref FROM hot) AS hot,
    p.ref IN (SELECT ref FROM hot) AND NOT EXISTS (SELECT 1 FROM arrived a WHERE a.env = 'base:' || p.repo AND a.merge_sha = p.merge_sha)
      AND NOT EXISTS (SELECT 1 FROM pull b WHERE b.repo = p.repo AND b.state = 'merged' AND b.base = s.hot_base AND b.branch = s.hot_branch AND b.merged_at > p.merged_at) AS owes
  FROM round r JOIN now_pull p ON p.card = r.card AND p.state = 'merged' LEFT JOIN repo s ON s.repo = p.repo;
CREATE TEMP VIEW last_verdict AS
  SELECT card, data, max(pos) AS pos FROM event WHERE kind = 'verdict' GROUP BY card;

CREATE TEMP TABLE now_merge AS SELECT * FROM any_merge WHERE 0;
CREATE INDEX temp.now_merge_card ON now_merge (card);
CREATE TEMP VIEW merged AS SELECT * FROM now_merge WHERE now;
CREATE TEMP TABLE now_verdict AS SELECT * FROM last_verdict WHERE 0;
CREATE INDEX temp.now_verdict_card ON now_verdict (card);
CREATE TEMP TABLE now_unmerged AS SELECT * FROM unmerged WHERE 0;
CREATE INDEX temp.now_unmerged_card ON now_unmerged (card);
-- A person put the card aside, with his words. Nobody starts on it, builder or verifier, until somebody takes the hold back, or a
-- builder began after it all the same, or work that began after it was merged. An answer does not end it, nor a merge of older work,
-- nor a person who had the card for a while. When work began: with the last lease before its pull request, else with what was first
-- seen of it; one first seen when it was merged may be older.
-- Words of one moment that differ, such as a hold and its release, have no order: `disputed`, and the card stays held. Unless
-- one of them followed from the other (`cause`): then the other one is past.
CREATE TEMP VIEW hold_word AS
  SELECT e.card, max(iif(e.data ->> 'value' IN ('', '0', 'false'), NULL, e.data ->> 'value')) AS value, max(e.pos) AS pos,
    count(DISTINCT coalesce(iif(e.data ->> 'value' IN ('', '0', 'false'), NULL, e.data ->> 'value'), '')) > 1 AS disputed
  FROM (SELECT card, max(at) AS at FROM event WHERE kind = 'field' AND ref = 'hold' GROUP BY card) l
  JOIN event e ON e.card = l.card AND e.kind = 'field' AND e.ref = 'hold' AND e.at = l.at
  WHERE NOT EXISTS (SELECT 1 FROM event c WHERE c.card = e.card AND c.kind = 'field' AND c.ref = 'hold' AND c.at = e.at AND c.cause = e.seq)
  GROUP BY e.card;
CREATE TEMP VIEW hold AS
  SELECT f.card, f.value, f.pos, f.disputed FROM hold_word f WHERE f.value IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM now_lease l WHERE l.card = f.card AND l.role = 'build' AND l.pos > f.pos)
    -- the first look at it; of one moment, one before the merge came first
    AND NOT EXISTS (SELECT 1 FROM now_merge m JOIN event e ON e.pos = (SELECT x.pos FROM event x WHERE x.kind = 'pull' AND x.ref = m.ref
        ORDER BY x.at, x.data ->> 'state' = 'merged', x.pos LIMIT 1)
      WHERE m.card = f.card AND e.pos > f.pos AND e.data ->> 'state' <> 'merged'
        AND NOT EXISTS (SELECT 1 FROM event b WHERE b.kind = 'branch' AND b.ref = m.repo || ':' || (e.data ->> 'branch') AND b.pos < f.pos)
        AND coalesce((SELECT max(l.pos) FROM now_lease l WHERE l.card = f.card AND l.role <> 'verify' AND l.pos < e.pos), e.pos) > f.pos);
CREATE TEMP TABLE now_hold AS SELECT * FROM hold WHERE 0;

CREATE TEMP VIEW judged AS
  SELECT r.card, r.kind, r.created, r.start, r.n AS round,
    (SELECT count(*) FROM now_merge m WHERE m.card = r.card AND m.now) AS merges,
    -- a verdict can be about the merges of an earlier round: the same commit was looked at again
    coalesce((SELECT min(m.in_production) FROM now_merge m WHERE m.card = r.card AND m.now),
      (SELECT min(m.in_production) FROM now_merge m JOIN now_verdict v ON v.card = m.card WHERE m.card = r.card AND m.merge_sha IN (SELECT value FROM json_each(v.data, '$.merges')))) AS in_production,
    (SELECT min(m.on_test) FROM now_merge m WHERE m.card = r.card AND m.now) AS on_test,
    EXISTS (SELECT 1 FROM now_merge m WHERE m.card = r.card AND m.hot) AS hot,
    EXISTS (SELECT 1 FROM now_merge m WHERE m.card = r.card AND m.owes) AS owes,
    coalesce((SELECT value FROM field f WHERE f.card = r.card AND f.name = 'verify'), '') AS verify,
    (SELECT max(pos) FROM event d WHERE d.card = r.card AND d.kind = 'dropped') AS dropped,
    -- closed on the old board, and nobody took that back
    coalesce((SELECT k.data ->> 'closed' = 1 AND k.pos > r.start FROM event k WHERE k.card = r.card AND k.kind = 'carried' ORDER BY k.pos DESC LIMIT 1), 0) AS closed_before,
    -- another part of the card is not merged yet
    EXISTS (SELECT 1 FROM now_pull p WHERE p.card = r.card AND p.state IN ('open', 'draft')) AS part_open,
    -- handed over: open, not a draft, nothing refuses its newest commit, and that is of this round or of a builder who was at work
    -- when it began. Of several parts one is enough: it can be merged, and the refused ones are taken up after it.
    EXISTS (SELECT 1 FROM now_pull p WHERE p.card = r.card AND p.state = 'open' AND NOT (p.checks = 'red' OR coalesce(p.conflict, 0) = 1 OR coalesce(p.review_ok, 1) = 0)
      AND p.head_pos > coalesce((SELECT min(l.pos) FROM now_lease l WHERE l.card = r.card AND l.role <> 'verify' AND l.pos < r.start AND (l.end_pos IS NULL OR l.end_pos > r.start)), r.start)) AS handed,
    (SELECT count(*) FROM now_lease l WHERE l.card = r.card AND l.role <> 'verify' AND l.end_pos IS NULL) AS builders,
    -- somebody went on building after the last merge: more of the card is coming
    EXISTS (SELECT 1 FROM now_lease l WHERE l.card = r.card AND l.role <> 'verify' AND l.end_pos IS NULL
      AND l.pos > (SELECT max(m.pos) FROM now_merge m WHERE m.card = r.card AND m.now)) AS goes_on,
    (SELECT min(l.at) FROM now_lease l WHERE l.card = r.card AND l.role = 'verify' AND l.end_pos IS NULL) AS verifying_since,
    (SELECT count(*) FROM now_lease l WHERE l.card = r.card AND l.role = 'build' AND l.how IN ('nothing', 'handed_over') AND l.pos > max(r.start, coalesce((SELECT f.pos FROM field f WHERE f.card = r.card AND f.name = 'retry'), ''))) AS builds,
    (SELECT count(*) FROM now_lease l WHERE l.card = r.card AND l.role = 'verify' AND l.how = 'nothing' AND l.pos > max(r.start, coalesce((SELECT f.pos FROM field f WHERE f.card = r.card AND f.name = 'retry'), ''))) AS idle_verifies,
    -- verdicts that failed in a row: a pass, a word of somebody who decides (sent back, a new Verify line or text, a retry that is not Tiller's) starts the count again
    (SELECT count(*) FROM event v WHERE v.card = r.card AND v.kind = 'verdict' AND v.data ->> 'pass' = 0
      AND v.pos > coalesce((SELECT max(x.pos) FROM event x WHERE x.card = r.card AND x.kind IN ('sent_back', 'verdict', 'field') AND (x.kind = 'sent_back' OR x.kind = 'verdict' AND x.data ->> 'pass' = 1
        OR x.kind = 'field' AND (x.ref IN ('verify', 'text') OR x.ref = 'retry' AND x.data ->> 'by' <> 'tiller'))), '')) AS fails,
    EXISTS (SELECT 1 FROM now_hold h WHERE h.card = r.card) AS held,
    -- git holds commits of this round that are in no merge
    EXISTS (SELECT 1 FROM now_unmerged u WHERE u.card = r.card AND u.pos > r.start) AS more,
    -- its last builder said that there is nothing to merge, and no pull request of this round says otherwise
    coalesce((SELECT l.how = 'handed_over' AND l.no_code FROM now_lease l WHERE l.card = r.card AND l.role = 'build' AND l.pos > r.start ORDER BY l.pos DESC LIMIT 1), 0)
      AND NOT EXISTS (SELECT 1 FROM now_pull p WHERE p.card = r.card AND (p.state IN ('open', 'draft') OR p.state = 'merged' AND p.merged_pos > r.start)) AS no_code,
    -- the last verdict, when it judged exactly these merges and this Verify text, and no close was taken back after it. One that
    -- named merges needs one of them to be the card's still: an unlinked pull request takes what was proven about it along. Only
    -- a verdict on work without code names none.
    coalesce((SELECT v.data ->> 'pass' = 1 AND v.pos > r.start
      AND (json_array_length(v.data, '$.merges') = 0
        OR EXISTS (SELECT 1 FROM now_merge m WHERE m.card = r.card AND m.merge_sha IN (SELECT value FROM json_each(v.data, '$.merges'))))
      AND NOT EXISTS (SELECT 1 FROM event k WHERE k.card = r.card AND k.kind = 'carried' AND NOT k.data ->> 'closed' AND k.pos > v.pos)
      AND v.data ->> 'verify' = coalesce((SELECT value FROM field f WHERE f.card = r.card AND f.name = 'verify'), '')
      AND NOT EXISTS (SELECT 1 FROM now_merge m WHERE m.card = r.card AND m.now AND m.merge_sha NOT IN (SELECT value FROM json_each(v.data, '$.merges')))
      FROM now_verdict v WHERE v.card = r.card), 0) AS accepted
  FROM round r;

-- The first line that holds is the state. Read `card`, a copy like those above.
CREATE TEMP VIEW card_rule AS
  SELECT j.*, CASE
    WHEN dropped > start THEN 'dropped'
    WHEN closed_before THEN 'done'
    -- `in_production` is NULL, unknown, only where the accepted work holds no code: there is nothing to release
    -- an accepted hotfix waits for the merge back into the branch of the work
    WHEN accepted AND NOT part_open THEN CASE WHEN owes THEN 'to_merge' WHEN in_production = 0 THEN 'to_release' ELSE 'done' END
    WHEN merges > 0 AND NOT part_open AND NOT goes_on AND NOT more THEN 'to_verify'
    WHEN builders > 0 THEN 'working'
    WHEN no_code THEN 'to_verify'
    WHEN held THEN 'to_start'
    WHEN merges > 0 AND NOT part_open AND more THEN 'working'
    WHEN handed THEN 'to_merge'
    ELSE 'to_start' END AS state
  FROM judged j WHERE kind = 'card';
CREATE TEMP TABLE card AS SELECT * FROM card_rule WHERE 0;
CREATE UNIQUE INDEX temp.card_key ON card (card);

-- What the page writes beside a state. None of them is a state, and more than one can hold.
CREATE TEMP VIEW wait AS
  SELECT card, data ->> 'until' AS until, data -> 'cards' AS cards, data ->> 'person' AS person, data ->> 'check_at' AS check_at, data ->> 'note' AS note,
    at, kind, max(pos) AS pos FROM event WHERE kind IN ('wait', 'wait_end') GROUP BY card;
CREATE TEMP VIEW open_question AS
  SELECT q.card, q.ref, q.at, q.data ->> 'kind' AS kind, q.data ->> 'text' AS text FROM event q WHERE q.kind = 'question'
  AND NOT EXISTS (SELECT 1 FROM event a WHERE a.kind = 'answer' AND a.ref = q.ref AND a.pos > q.pos AND a.data ->> 'outcome' <> 'defer');
CREATE TEMP VIEW any_label AS
  SELECT card, 'no_verify' AS label, '' AS about FROM card WHERE state = 'to_start' AND verify = ''
  UNION ALL SELECT card, 'stuck', cast(max(builds, idle_verifies) AS TEXT) FROM card WHERE state = 'to_start' AND builds >= 3 OR state = 'to_verify' AND idle_verifies >= 3 AND verifying_since IS NULL
  -- after one failed verdict the next builder starts by itself, with what the verifier found; after two the coordinator looks
  UNION ALL SELECT card, 'failed_often', cast(fails AS TEXT) FROM card WHERE state = 'to_start' AND fails >= 2
  UNION ALL SELECT card, 'verifying', verifying_since FROM card WHERE verifying_since IS NOT NULL AND state = 'to_verify'
  UNION ALL SELECT card, 'needs_test_site', '' FROM card WHERE state = 'to_verify' AND NOT on_test AND NOT hot
  UNION ALL SELECT card, 'needs_production', '' FROM card WHERE state = 'to_verify' AND NOT on_test AND hot
  UNION ALL SELECT card, 'needs_backmerge', '' FROM card WHERE state = 'to_merge' AND accepted AND owes
  -- a hotfix that is ready to merge waits for the user: nothing merges into production by itself
  UNION ALL SELECT DISTINCT c.card, 'at_gate', p.ref FROM card c JOIN now_pull p ON p.card = c.card AND p.state = 'open' AND p.checks = 'green' AND p.held = '[]' AND NOT coalesce(p.conflict, 0)
    WHERE c.state = 'to_merge' AND p.ref IN (SELECT ref FROM hot)
  UNION ALL SELECT card, 'asked_you', ref FROM open_question WHERE card <> ''
  -- the person's word is there and nobody has settled it yet; it may be a no
  UNION ALL SELECT DISTINCT q.card, 'answered', q.ref FROM event q JOIN event a ON a.kind = 'answer' AND a.ref = q.ref AND a.data ->> 'outcome' = 'answer'
    WHERE q.kind = 'question' AND q.card <> '' AND NOT EXISTS (SELECT 1 FROM event m WHERE m.kind = 'message' AND m.data ->> 'kind' = 'done' AND m.data ->> 'answers' = 'answer:' || q.ref)
  -- until its time; one that names no time, card or person (a pull request, a run, a deploy) until somebody or waitsThatEnd ends it
  UNION ALL SELECT w.card, 'not_before', coalesce(w.until, w.check_at, '') FROM wait w WHERE w.kind = 'wait'
    AND (w.until > now() OR w.until IS NULL AND w.person IS NULL AND coalesce(json_array_length(w.cards), 0) = 0)
  -- the coordinator's wait is over once they name the cards to wait for: when those are done the card goes on by itself.
  -- Code that is merged is there to build on: nobody waits for that card's deploy or verdict (a hold says so where it must)
  UNION ALL SELECT w.card, 'waits_for_person', w.person FROM wait w WHERE w.kind = 'wait' AND w.person IS NOT NULL
    AND NOT (w.person = 'coordinator' AND EXISTS (SELECT 1 FROM field f WHERE f.card = w.card AND f.name = 'depends_on' AND f.pos > w.pos AND f.value NOT IN ('', '[]')))
  UNION ALL SELECT w.card, 'after', o.card FROM wait w, json_each(w.cards) d JOIN card o ON o.card = d.value WHERE w.kind = 'wait' AND o.state NOT IN ('done', 'to_release', 'dropped') AND NOT (o.state = 'to_verify' AND EXISTS (SELECT 1 FROM now_merge m WHERE m.card = o.card AND m.now))
  UNION ALL SELECT f.card, 'after', o.card FROM field f, json_each(iif(json_valid(f.value), f.value, '[]')) d JOIN card o ON o.card = d.value WHERE f.name = 'depends_on' AND o.state NOT IN ('done', 'to_release', 'dropped') AND NOT (o.state = 'to_verify' AND EXISTS (SELECT 1 FROM now_merge m WHERE m.card = o.card AND m.now))
  UNION ALL SELECT card, 'on_hold', value FROM now_hold
  -- facts of one moment that contradict each other: nobody starts until a newer one says which it is
  UNION ALL SELECT card, 'facts_conflict', 'hold' FROM now_hold WHERE disputed
  UNION ALL SELECT DISTINCT card, 'facts_conflict', ref FROM now_pull WHERE disputed
  UNION ALL SELECT DISTINCT p.card, 'refused', CASE WHEN p.review_ok = 0 THEN 'review' WHEN p.conflict = 1 THEN 'conflict' ELSE 'checks' END FROM now_pull p JOIN card c ON c.card = p.card
    WHERE c.state IN ('to_start', 'working') AND p.state = 'open' AND (p.checks = 'red' OR p.conflict = 1 OR p.review_ok = 0)
  UNION ALL SELECT c.card, 'more_to_merge', min(u.ref) FROM card c JOIN now_unmerged u ON u.card = c.card AND u.pos > c.start WHERE c.state = 'working' AND c.builders = 0 GROUP BY c.card
  UNION ALL SELECT l.card, 'by_hand', l.attempt FROM lease l WHERE l.end_pos IS NULL AND l.role = 'person';
-- made again also when the next `until` of a wait is over
CREATE TEMP TABLE now_label AS SELECT * FROM any_label WHERE 0;
CREATE INDEX temp.now_label_card ON now_label (card);
CREATE TEMP VIEW label AS SELECT * FROM now_label;

-- Still on hold although the person has answered a question on the card since, or work of it was merged: the coordinator takes the
-- hold back or sets it again. `at`: the last of these. Not before the answer is settled, nor while somebody has the card.
CREATE TEMP VIEW still_held AS
  SELECT h.card, h.value, s.at, max(s.pos) AS pos FROM now_hold h JOIN card c ON c.card = h.card AND c.state IN ('to_start', 'to_merge', 'to_verify')
    JOIN (SELECT q.card, a.at, a.pos FROM event q JOIN event a ON a.kind = 'answer' AND a.ref = q.ref AND a.data ->> 'outcome' = 'answer' WHERE q.kind = 'question'
      UNION ALL SELECT card, at, pos FROM now_merge) s ON s.card = h.card AND s.pos > h.pos
  WHERE NOT EXISTS (SELECT 1 FROM label x WHERE x.card = h.card AND x.label IN ('asked_you', 'answered', 'by_hand', 'verifying')) GROUP BY h.card;

-- Put aside for the person: he has it, whatever else it waits for, until he has answered. What comes then is the coordinator's.
CREATE TEMP VIEW for_you AS
  SELECT h.card, (SELECT e.at FROM event e WHERE e.pos = h.pos) AS at FROM now_hold h JOIN card c ON c.card = h.card AND c.state IN ('to_start', 'to_merge', 'to_verify')
  WHERE h.value LIKE 'for you%' AND h.card NOT IN (SELECT card FROM still_held) AND NOT EXISTS (SELECT 1 FROM label x WHERE x.card = h.card AND x.label IN ('answered', 'verifying'));

-- The coordinator has it. An agent that names the card in its task (the hook lets no other start) holds it while it lives:
-- until its file says it finished, or a quarter of an hour of silence.
CREATE TEMP VIEW card_agent AS
  SELECT DISTINCT l.card FROM link l WHERE l."on" = 1 AND l.ref GLOB 'claude-code:*/*'
    AND NOT coalesce((SELECT r.data ->> '$.value.finished' FROM event r WHERE r.kind = 'reading' AND r.ref = 'finished:' || l.ref ORDER BY r.pos DESC LIMIT 1), 0)
    AND EXISTS (SELECT 1 FROM event u WHERE u.ref = l.ref AND u.kind IN ('link', 'usage') AND u.pos > strftime('%Y-%m-%dT%H:%M:%fZ', now(), '-15 minutes') || '~');
-- So does his answer to a row of the inbox, for the same quarter of an hour, as long as nothing came of it yet: what came of
-- it says where the card stands, and an agent of the card that has ended since ended that work.
CREATE TEMP VIEW taken AS
  SELECT card FROM card_agent
  UNION SELECT m.card FROM event m WHERE m.kind = 'message' AND m.card <> '' AND m.data ->> 'kind' = 'done' AND m.data ->> 'by' = 'coordinator'
    AND m.at > strftime('%Y-%m-%dT%H:%M:%fZ', now(), '-15 minutes')
    AND NOT EXISTS (SELECT 1 FROM event x WHERE x.card = m.card AND x.pos > m.pos AND x.kind IN ('lease', 'lease_end', 'verdict', 'sent_back', 'wait', 'wait_end', 'field', 'question'))
    AND NOT EXISTS (SELECT 1 FROM link l JOIN event r ON r.kind = 'reading' AND r.ref = 'finished:' || l.ref AND r.pos > m.pos AND r.data ->> '$.value.finished' WHERE l.card = m.card AND l."on" = 1);

-- Who may start now, the first one first. Every label holds the card, builder and verifier alike, except those named here.
CREATE TEMP VIEW queue AS
  SELECT c.card, iif(c.state = 'to_start', 'build', 'verify') AS role,
    coalesce((SELECT value FROM field WHERE card = c.card AND name = 'priority'), 'P2') AS priority,
    coalesce((SELECT cast(g.value AS REAL) FROM field f JOIN field g ON g.card = f.value AND g.name = 'rank' WHERE f.card = c.card AND f.name = 'goal'), 999) AS goal_rank,
    c.created
  FROM card c WHERE c.state IN ('to_start', 'to_verify') AND c.verify <> ''
    AND NOT EXISTS (SELECT 1 FROM label l WHERE l.card = c.card AND l.label NOT IN ('refused', 'no_verify', 'more_to_merge'))
    -- nobody beside whoever has it, also when that is an agent Tiller did not start and cannot see the end of
    AND NOT EXISTS (SELECT 1 FROM now_lease l WHERE l.card = c.card AND l.end_pos IS NULL)
    AND c.card NOT IN (SELECT card FROM card_agent)
  -- after the urgent ones, what is finished is verified before anything new is started (user, 2026-12-28)
  -- a test that fails at night has no goal, and would wait behind every card that has one: its fix is taken before them
  ORDER BY priority <> 'P0', c.state = 'to_start', goal_rank, priority, c.card NOT GLOB 'E2E-[0-9]*', c.created, c.card;
