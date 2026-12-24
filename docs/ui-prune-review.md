# Designer review of the 10 weak folds (REQ-242, 2026-12-20)

Input: `prune-meeting.md` "Moved after the reveal": B5, C1, C9, D2, D4, D5, E1, F4, G2, H6 were decided only because a seat moved to fold after the reveal. Rules used: D-U54 (bar = c34 + old board, packed instrument panels), D-U55 (many gauges), D-U51 (superset of the reference), D-U45 (a fold is a placement decision; duplicates go away), no explanatory text.

Verdict word: KEEP = stays where it is today, not folded. FOLD = readout lives in the factory; separate panel removed. CUT = removed (one place is enough).

| ID | Item | Verdict | One-line reason |
| --- | --- | --- | --- |
| B5 | Language toggle 中/EN | KEEP | One click, used on the first screen; a "settings kiosk" hides it behind a world click and the world has no settings object. |
| C1 | View tabs All / Line / Front / Back / Machine room | KEEP | The tabs are the camera presets and are already the superset of the "click a sign to frame" idea; a sign-only version has no target when the camera is on the far side. |
| C9 | Line labels with meeting room | KEEP | The line sign and its meeting room already exist in the world (D-U49/D-U50); nothing separate left to fold. |
| D2 | Rail trends: live sessions, output speed | KEEP | Trend sparklines are the right-panel instruments D-U55 asks for; the work hall shows count only, not a 30-minute line. |
| D4 | Orchestration overhead (tile and gauge) | FOLD to one | Two views of one field: keep the control-room gauge (SPEND group) and the 7-day rail tile only while it has a series; no third copy. |
| D5 | Token rate table (6 rows) | KEEP | Six measured rates with no other home; folding to "utility meters" needs world art that does not exist yet. |
| E1 | Control-room header: AI n running, Machines n/m, colour key, live | FOLD (counts), KEEP (key, live) | The AI count is the top-bar tile and the machine count is the health lamp; the colour key and the live chip describe the gauges below and stay. |
| F4 | Ledger timeline and release history | KEEP (as the release card history) | It is the only record of past releases; the release gate card already shows it; no new plaque. |
| G2 | Patterns overlay | KEEP | Product vote was delete, clutter and data folded on a world board that does not exist; it feeds D-U40d decisions; stays one click behind the pattern chip. |
| H6 | Resend monthly quota chip | KEEP | Part of the services row with the other balances; a lone kiosk for one chip adds a world object with no second use. |

Result: 7 of the 10 flip back to keep, 1 folds to one place (D4), 1 is split (E1), 1 keeps the release card (F4). The meeting's fold bias showed most where the fold needed art the world does not have.

# Landing (REQ-242, tiller branch req-242-prune)

Already gone before this card (verified by search, no hit in `packages/ui/src`): Lv and level bar, ledger sheet and tab, medals and P0 streak, Actions minutes line and donut, staging human-session counts, layout edit mode, runner pill row.

Done in this branch (UI only):
- Spend cap: the rail ring and "/ cap" text are gone; the ring is today's share of the month. `cap` removed from the UI view type.
- Runner small labels: the runner count chip in the legend and the runner ticks in each machine card header are gone. The "Runners busy" dials and the world racks stay.
- E7 "Sites, backups, pipelines" pill row removed. Every pill duplicated the rail health grid (Staging, Production, CI on dev, Full E2E, Deploy); Backups moved into the health grid as a lamp.
- E1 control-room header: AI count and machine count removed (duplicates); colour key and live chip stay.
- Rail service lamps (`RailSources`) removed: same services as the control-room services row and the world kiosks.

Not done (needs world art or a later card; listed so nobody thinks it was forgotten): A3-A7, B1, B2, B6 KPI ribbon into world signs; C2, C3 stage strip and legend into chips and signs; D1, D3, D6-D8, D10, D11 rail blocks into structures; E3-E5, E8, E9 gauges onto stations and racks; F1, F2 goals sheet into the intake station; G1, G4 overlays into the work hall; H3-H5 all-factories scene. Reason: each needs a new object in `packages/world`, and D-U54/D-U55 make the packed panels part of the reference bar, so removing them before the object exists would lose readouts (D-U51 superset rule). The remaining 30 folds are a separate world-package card.

# Step 2 (REQ-375, branch req-375-fold): the remaining folds

Rule used: a fold removes the duplicate panel only if the world already shows the same readout, or a carrying object is added in `packages/world` that shows all of it (D-U51 superset). A readout the world cannot carry with its freshness/unknown marks (`Readout`) or its click target stays where it is. Evidence: `/home/you/work/e2e-results/req375-shots/` (`before-*` and `after-*`, en and zh, 1920x1080) and the specs below.

| ID | Item | Verdict | Evidence / reason |
| --- | --- | --- | --- |
| C2 | Stage strip (route line) | FOLDED | The 14 numbered chips on the belts carry the same step number, name, count and running/failed/done state (`parity.spec` c1 checks all 14 chips; the strip panel is asserted gone). Before and after both read Intake 16, Ready 132, Working 34, Merged to dev 1, Test room 100, Done 8. A factory without a route line keeps the group strip (its group sums are not chips). |
| C3 | Legend: lamps, racks, places | FOLDED (new world object) | `layout.legend` + `WorldInput.legend`: an entrance sign in front of the plant. Same 7 lamp colours with counts (4, 133, 1, 0, 1, 2, 5 before and after), each still opens its list (`goals.spec`), 3 rack colours, the places row with off state and tooltip (`sources.spec` selector moved). |
| A3 | Tabs Factory / Goal | SKIP | The Goals sheet has sort, autofill switch and forms; no world object can host it. The tab stays the only entry. |
| A4 | KPI Done today + yesterday | SKIP | The Done chip shows the total (8), not today (14) or yesterday (64). The KPI renders freshness and unknown through `Readout`; a world text cannot. |
| A5 | KPI Lead time median | SKIP | Same: no world object holds it; freshness marks. |
| A6 | KPI In progress | SKIP | The total (276) is shown nowhere else; chips give the parts only. |
| A7 | KPI AI running | SKIP | Opens the Agents overlay; the work hall shows workers, not the count and the working/waiting/coordinator split. |
| B1 | KPI Spent today | SKIP | Only duplicate is the control-room gauge, not a world object. |
| B2 | KPI Open P0 | SKIP | No world copy of the number; alarm tint. |
| B4 | New work button | SKIP | Primary action; an intake console would hide it behind a camera view. |
| B6 | "N needs you" pill | SKIP | Opens the queue; beacons only exist for decisions that have a station. |
| D1 | Rail "Your decisions" | SKIP | Shows title and wait of the oldest 4; beacons carry a count and no title. |
| D3 | Rail trends CPU, memory, disk wait | SKIP | Sparkline history has no world carrier. The host tag shows only the current disk and memory. |
| D6 | Health: Staging and Production cards | SKIP | The site sign has p95 and 4 readings, not the commit, probe failures, db/jobs/storage lamps; p95 loses its stale mark. |
| D7 | Uptime 30 days strip | SKIP | A 30-cell strip needs a new sprite-side plaque; the one-day-of-data issue is open. |
| D8 | Health rows grid | SKIP | 10 rows with state words, no matching world object for most. |
| D10 | "What each AI is doing" | SKIP | Needs ticket, step, last progress per worker tag. |
| D11 | Connected chips | SKIP | No lamp objects on the repo and workstations yet. |
| E3 | Pipeline and quality gauges | SKIP | Only "To release" has a world copy (the gate beacon); gauges keep unknown and stale states. |
| E4 | Spend gauges | SKIP | No world meter. |
| E5 | Dev-machine gauges | SKIP | World has racks and heavy bays, not the gauges (load, cores, tok/s). |
| E7 | Sites row | ALREADY DONE (REQ-242) | |
| E8 | Services and balances row | SKIP | Kiosk faces show a lamp count; the row shows each headline number, failed state and tooltip rows. |
| E9 | Machines row and cards | SKIP | Cards hold per-machine CPU, memory, disk bars; machine tags hold one line. |
| F1, F2 | Goals sheet, forecast | SKIP | Same as A3. |
| G1 | Agents overlay | SKIP | Table with state tally and ticket links. |
| G4 | Decision queue overlay | SKIP | Tabs, sort, filter. |
| H3, H4 | All-factories view | SKIP | Not built; needs an estate scene. |
| H5 | First-run panel | SKIP | Not built. |

Result: 2 folded (C2, C3, one with a new carrying object), 1 already done, 27 skipped with the reason above. The skipped ones need a new world object and a way to show freshness and unknown states in it; each is its own card.
