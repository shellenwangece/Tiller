---
version: alpha
name: Tiller cockpit (c34 look)
description: Daylight 2.5D factory world under dark-glass mission-control panels. Tokens mirror packages/ui/src/style/c34.css; `pnpm design` fails when they drift.
colors:
  primary: "#2f62e0"
  cobalt: "#5b8cff"
  orange: "#f59a23"
  amber: "#f2c94c"
  mint: "#35d0a2"
  red: "#ff5d62"
  violet: "#a487ff"
  mint-deep: "#0f7a5c"
  ink: "#eef1f8"
  ink-2: "#b3bccf"
  ink-3: "#7f89a1"
  ink-dark: "#1c2233"
  on-mint: "#06281d"
  white: "#ffffff"
  panel: "#1b2132"
  stage: "#d5dcea"
  gauge-track: "#353d55"
  gauge-tick: "#5d6782"
  gauge-needle: "#ffffff"
typography:
  body:
    fontFamily: Geist
    fontSize: 12.5px
    fontWeight: 400
    lineHeight: 1.4
    fontFeature: '"tnum"'
  title:
    fontFamily: Geist
    fontSize: 12.5px
    fontWeight: 700
  brand:
    fontFamily: Geist
    fontSize: 16px
    fontWeight: 700
  heading:
    fontFamily: Geist
    fontSize: 18px
    fontWeight: 700
    lineHeight: 1.3
  button:
    fontFamily: Geist
    fontSize: 12px
    fontWeight: 700
  kpi-value:
    fontFamily: Geist
    fontSize: 18px
    fontWeight: 700
    lineHeight: 1.15
  gauge-value:
    fontFamily: Geist
    fontSize: 14.5px
    fontWeight: 700
    lineHeight: 1.1
  label:
    fontFamily: Geist
    fontSize: 11.5px
    fontWeight: 600
  caption:
    fontFamily: Geist
    fontSize: 11px
    fontWeight: 500
overlays:
  line: "rgba(255,255,255,.1)"
  fill: "rgba(255,255,255,.065)"
rounded:
  sm: 6px
  md: 8px
  lg: 12px
  xl: 18px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  stage-width: 1920px
  stage-height: 1080px
  top-bar-height: 62px
  rail-width: 404px
  console-height: 318px
motion:
  needle:
    duration: 1400ms
    delay: 0ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
  surface-enter:
    duration: 450ms
    delay: 0ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
components:
  needs-you-button:
    backgroundColor: "{colors.orange}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.lg}"
    height: 42px
  needs-you-beacon:
    backgroundColor: "{colors.orange}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.lg}"
  needs-you-count:
    backgroundColor: "{colors.orange}"
    textColor: "{colors.ink-dark}"
  button-go:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.md}"
    height: 26px
  button-ok:
    backgroundColor: "{colors.mint}"
    textColor: "{colors.on-mint}"
    rounded: "{rounded.md}"
    height: 26px
  tab-on:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.md}"
  panel-text:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
  panel-text-secondary:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink-2}"
  stage-label:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.md}"
  gauge-dial:
    backgroundColor: "{colors.gauge-track}"
    textColor: "{colors.gauge-needle}"
  gauge-tick-mark:
    backgroundColor: "{colors.gauge-tick}"
    textColor: "{colors.gauge-needle}"
  gauge-chip:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.gauge-needle}"
  status-lights:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.cobalt}"
  status-warn:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.amber}"
  status-bad:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.red}"
  status-ok:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.mint}"
  meeting-accent:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.violet}"
  text-on-stage:
    backgroundColor: "{colors.stage}"
    textColor: "{colors.ink-dark}"
  zone-ok:
    backgroundColor: "{colors.white}"
    textColor: "{colors.mint-deep}"
  quiet-text:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink-3}"
---

# Tiller DESIGN.md

Format: [google-labs-code/design.md](https://github.com/google-labs-code/design.md) (npm package @google/design.md 0.5.0, spec alpha). Tokens above are the normative values. The shipped cockpit CSS is the source of truth for them: `packages/ui/src/style/c34.css`. `pnpm design` (tools/design-check) lints this file and fails when a token no longer equals the CSS, when a CSS colour variable has no token, or when a text/background pair drops under WCAG AA 4.5:1.

AI that builds or changes any Tiller UI reads this file first. Change a token and the CSS in the same commit, then run `pnpm design`.

## Overview

A big, colourful 2.5D factory fills the stage in daylight. Dark-glass panels around it hold real instruments: gauges, sparks, lamps, lists. The look must feel technical, refined and packed with real data, and every number has a live source or an honest "unknown". The reference bar is the c34 concept plus the old board page. A new design is accepted only if it beats that reference when compared side by side (D-U54, 12-18).

## Colors

One colour rule, written in the CSS and binding for all UI:

- **Orange** (`orange`) means this waits for you. Text on orange is `ink-dark`, never white (white on orange is 2.1:1 and fails AA).
- **Amber** means look at this. **Red** means failed. **Mint** means healthy. **Cobalt** means running. **Violet** means a meeting.
- Approving is an action, not a health state: the main action button is white (`button-go`), never mint.
- `ink`, `ink-2`, `ink-3` are the text steps on dark glass. `ink-dark` is text on the daylight stage and on white chips.
- `panel` is the opaque base of the glass gradient (the CSS draws it at 92% alpha). `line` and `fill` (key `overlays`) are translucent white hairlines and fills. They sit on `panel`, so the linter cannot contrast-check them.

## Typography

Geist (SIL OFL 1.1), falling back to Noto Sans SC and Microsoft YaHei for Chinese. Tabular numbers everywhere (`font-feature-settings: "tnum"`). Small and dense: body 12.5px, labels 11.5px, captions 11px, KPI values 18px, headings stop at 18px. Two weights in practice: 500 and 700.

## Layout

Fixed 1920x1080 stage, scaled to the window. 4px grid with 8, 12 and 16px steps. Top bar 62px high, right rail 404px wide, control room 318px high. Primary test size is 1920x1080, with iPad sizes as second (user decision). iPhone web is not a target.

## Elevation & Depth

Panels are dark glass: a vertical gradient from `panel` at 92% to a darker base, a 1px white hairline at 10%, an inset top highlight and a soft large shadow. World labels are white chips with a 1px under-edge and a soft shadow. Buttons carry an inset bottom edge (`inset 0 -2px 0 rgba(0,0,0,.25)`) and sink 1px when pressed.

## Shapes

Radius steps: 6 (tags), 8 (buttons, chips), 12 (cards, big buttons), 18 (panels). Status lights are 8px circles with a glow in their own colour.

## Motion & Micro-interaction

Gauge needles ease over 1.4s, decisions and sheets enter in 0.35 to 0.45s on the same curve. Beacons hop. Nothing animates for decoration only. `prefers-reduced-motion` turns all animation and transitions off (already in the CSS).

## Voice & Content Strategy

- No explanatory paragraphs in the UI. Labels, values, units. Empty states are one short line (D-U43, kept as a style rule in spirit; D-U54 reopened the layout).
- A readout that is not known shows `unknown`, never `0`. Missing data is compact, not an empty dial.
- Chinese and English both ship. Every UI change gets a 1920x1080 screenshot in each.

## Components

Component tokens above are the pairs the contrast check covers. They are bound to real selectors in `tools/design-check/src/bindings.ts`. Add a component token whenever a new text-on-background pair appears.

## Design rules

Design decisions from the user, in force (USER-DECISIONS.md, series dated 2026-12-18; the 12-17 series reuses D-U31..D-U41 for non-UI process decisions and is not listed here). Superseded ones are kept so nobody revives them.

### D-U31 to D-U53 (2026-12-18)

- **D-U31** Keep the instrument-panel feel: many gauges and dials. Unavailable data is compact (no empty dial). Every measurable thing gets a real gauge once its source is connected. Prefer more sources and gauges over more text.
- **D-U32, D-U33 (superseded by D-U54)** Two extreme looks (restrained, cool). Not built.
- **D-U34** Meeting = script-run form, not chat. Three kinds only: blind panel, design review, pre-mortem. Each seat has a lens; one named decider who is never a seat; every meeting links an item; caps per meeting; output is a short decision record.
- **D-U35** Backend collects all data first (real, live), then visuals are drawn. Every gauge and field has a live source or an explicit "not available" reason. Stream changes, no stale polling.
- **D-U36** One screen. Desk first, 1920x1080 primary, must scale to 4K and to a second device through a read-only link. Wall-only features are secondary.
- **D-U37** Remote machine metrics (CPU, memory, disk, load, uptime) are read-only over SSH, fixed whitelisted commands, interval of 30s or more.
- **D-U38** No daily spend cap and no spend-cap display. Spend is a gauge and history only. Plan quotas and machine capacity are the only limits.
- **D-U39, D-U40** The factory is the core. It stays the main picture in every view, not hidden behind a key. (Its "quiet neutral palette" part is superseded by D-U53.)
- **D-U42, D-U43 (superseded by D-U54)** Bars-only numbers and a single "not connected" line. Not applied.
- **D-U44** Low-value features are pruned by the team without asking per item. Delete from UI, views, docs and cards; keep a short "removed and why" list. Contested or irreversible items come back as a question.
- **D-U45** Prune result: deleted Lv level, Ledger sheet, medals and streak, every spend-cap display, Actions minutes/donut/$ budget, staging "human sessions, errors". 41 surfaces fold into the factory world; 18 are kept (factory switcher, mode chip, search, ghost stations, service kiosks, probe signs, beacons, toast, quota gauges, efficiency tiles, cost sheet, ticket, decision cards, release checks line, new-work estimate, drive dialog, shadow page, links page). REQ-714 later removed the efficiency tiles and the CI and quota blocks of the rail.
- **D-U46** Every UI surface is a deletion candidate. The factory is the core; the whole experience is built around it (entry points, drill-downs and status live in or on the factory first).
- **D-U47, D-U48** Layout edit mode and the control-room runner pill row are deleted.
- **D-U49** The meeting card stays both: the room in the factory shows state, a click opens the full meeting card.
- **D-U50** Enough slots, mirroring real load: many projects = several meeting rooms, several workers = several workbenches. Capacity grows and shrinks with real concurrency (worker ceiling 10 now). Every bench and room maps to a real session or meeting, no decoration.
- **D-U51** Reproduce the full pipeline of the current board (every stage, state, flow, action). Things deleted in D-U45..D-U48 stay deleted.
- **D-U52** Board-parity rebuild: three AIs build it on their own branches, debate, then one consensus.
- **D-U53** The factory's art and style are decided (the c34-based look) and are the same everywhere. Never redraw the factory, its colours or sprites. Effects may sit on top (glow on state change, particles on belts).

### D-U54 to D-U62 (2026-12-18)

- **D-U54** The bar is c34 plus the old board: a big colourful factory filling the stage, a control room full of real gauges, a right panel of trends and health. Tiller UI is the shipped cockpit improved toward that bar. No "two looks from scratch". Extra effects only if they beat the reference side by side. Supersedes D-U32, D-U33, D-U42, D-U43.
- **D-U55** Many gauges and knobs, a professional right panel packed with real instruments, and the gauge UI must feel refined, not rough. The factory is drawn complex: as long and detailed as the real pipeline (every real stage, line and loop).
- **D-U56** Realness comes from surface micro-texture and soft layered light, not geometry count: edge wear, grime, noisy roughness and colour, soft contact shadows, ambient occlusion, gradients. Inside the decided style (D-U53).
- **D-U57** Phone line release steps are drawn: merge, cloud build, internal test build, push check, store review, store release. Steps not yet possible are drawn unlit with the next setup hint.
- **D-U58** Morning auto-fix runs for all failing nightly E2E items, no daily cap. Fixes go through the normal PR and CI path into the test branch only.
- **D-U59** Customer feedback uses the emergency-fix line, no separate flow. Daily report page kept: facts and numbers only, image export allowed, no AI-written summary sentence. No customer report page now.
- **D-U60** Release confirmation keeps the passphrase (salted hash on the user's machine, 5 wrong tries in 15 min lock). Not a double click.
- **D-U61** Read-only copy for phone or second screen may go through a reverse proxy on the user's VPS: read-only token, GET only, no secrets or raw logs in the view, 390px layout.
- **D-U62** Build the three extras: worker-route demo animation, AI effective hours, goal groups with copy-progress. The headline figure is "AI worked N hours today", from measured run time, never estimates.

## Do's and Don'ts

- Do put text on `orange` in `ink-dark`. Don't use white on orange.
- Do keep every text/background pair at 4.5:1 or better. Add the pair as a component token so `pnpm design` checks it.
- Do show unknown as `unknown`. Don't show 0 for missing data.
- Do add a gauge or a number with a live source. Don't add an explanatory paragraph.
- Do change the token and the CSS together. Don't hard-code a colour, size or timing in CSS or TSX that has a token.
- Don't redraw the factory or recolour its sprites (D-U53). Don't show a spend cap (D-U38). Don't revive deleted surfaces (D-U45..D-U48).
- Don't ship a redesign that is worse than the c34 reference side by side (D-U54).
