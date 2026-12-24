// Which CSS rule each DESIGN.md token must equal. Every token in DESIGN.md needs a row here, and every colour
// variable in :root needs a token: `pnpm design` fails on either gap, so a token cannot float free of the CSS.
export type Ref = readonly [selector: string, prop: string];

/** Colour tokens read from a :root variable (exact, alpha included). */
export const colorVars: Record<string, string> = {
  cobalt: '--cobalt', orange: '--orange', amber: '--amber', mint: '--mint', red: '--red', violet: '--violet',
  ink: '--ink', 'ink-2': '--ink2', 'ink-3': '--ink3',
  'gauge-track': '--g-track', 'gauge-tick': '--g-tick', 'gauge-needle': '--g-needle',
};

/** Translucent overlays (DESIGN.md key `overlays`, not contrast-checkable). */
export const overlayVars: Record<string, string> = { line: '--line', fill: '--fill' };

/** Colour tokens read from a rule: the first colour literal of the value (alpha ignored unless the token has one). */
export const colorRules: Record<string, Ref> = {
  primary: ['.brand i', 'background'],
  'mint-deep': ['.st.l2 b', 'color'],
  'ink-dark': ['#labels', 'color'],
  'on-mint': ['.btn.ok', 'color'],
  white: ['.btn.go', 'background'],
  panel: ['.panel', 'background'],
  stage: ['html', 'background'],
};

export type FontBinding = { sel: string; size?: true; weight?: true; lh?: true; family?: true; feature?: true };
export const fonts: Record<string, FontBinding> = {
  body: { sel: 'body', size: true, weight: true, lh: true, family: true, feature: true },
  title: { sel: '.h', size: true, weight: true },
  brand: { sel: '.brand', size: true, weight: true },
  heading: { sel: '#focus h2', size: true, lh: true },
  button: { sel: '.btn', size: true, weight: true },
  'kpi-value': { sel: '.kpi b', size: true, weight: true, lh: true },
  'gauge-value': { sel: '.g-val', size: true, weight: true, lh: true },
  label: { sel: '.kpi>span', size: true, weight: true },
  caption: { sel: '.h small', size: true, weight: true },
};

export const rounded: Record<string, Ref> = {
  sm: ['.fx-shadow', 'border-radius'], md: ['.btn', 'border-radius'], lg: ['.tabs', 'border-radius'], xl: ['.panel', 'border-radius'],
};

export const spacing: Record<string, Ref> = {
  xs: ['.tabs', 'padding'], sm: ['.brand', 'gap'], md: ['.fx-box', 'padding'], lg: ['#focus', 'padding'],
  'stage-width': ['#stage', 'width'], 'stage-height': ['#stage', 'height'],
  'top-bar-height': ['#top', 'height'], 'rail-width': ['#rail', 'width'], 'console-height': ['#console', 'height'],
};

export const motion: Record<string, Ref> = { needle: ['.g-needle', 'transition'], 'surface-enter': ['#focus', 'transition'] };

type CompBinding = { backgroundColor?: Ref; textColor?: Ref; rounded?: Ref; height?: Ref };
export const components: Record<string, CompBinding> = {
  'needs-you-button': { backgroundColor: ['.youpill', 'background'], textColor: ['.youpill', 'color'], rounded: ['.youpill', 'border-radius'], height: ['.youpill', 'height'] },
  'needs-you-beacon': { backgroundColor: ['.beacon .tag', 'background'], textColor: ['.beacon .tag', 'color'], rounded: ['.beacon .tag', 'border-radius'] },
  'needs-you-count': { backgroundColor: ['.no', 'background'], textColor: ['.no', 'color'] },
  'button-go': { backgroundColor: ['.btn.go', 'background'], textColor: ['.btn.go', 'color'], rounded: ['.btn', 'border-radius'], height: ['.btn', 'height'] },
  'button-ok': { backgroundColor: ['.btn.ok', 'background'], textColor: ['.btn.ok', 'color'], rounded: ['.btn', 'border-radius'], height: ['.btn', 'height'] },
  'tab-on': { backgroundColor: ['.tabs button.on', 'background'], textColor: ['.tabs button.on', 'color'], rounded: ['.tabs button', 'border-radius'] },
  'panel-text': { backgroundColor: ['.panel', 'background'], textColor: ['body', 'color'], rounded: ['.panel', 'border-radius'] },
  'panel-text-secondary': { backgroundColor: ['.panel', 'background'], textColor: ['.g-label', 'color'] },
  'stage-label': { backgroundColor: ['.st', 'background'], textColor: ['#labels', 'color'], rounded: ['.st', 'border-radius'] },
  'gauge-dial': { backgroundColor: ['.g-track', 'stroke'], textColor: ['.g-needle path', 'fill'] },
  'gauge-tick-mark': { backgroundColor: ['.g-tick', 'stroke'], textColor: ['.g-needle path', 'fill'] },
  'gauge-chip': { backgroundColor: ['.panel', 'background'], textColor: ['.g-needle path', 'fill'] },
  'status-lights': { backgroundColor: ['.panel', 'background'], textColor: ['.lamp.run i', 'background'] },
  'status-warn': { backgroundColor: ['.panel', 'background'], textColor: ['.gauge.warn .g-val', 'color'] },
  'status-bad': { backgroundColor: ['.panel', 'background'], textColor: ['.gauge.bad .g-val', 'color'] },
  'status-ok': { backgroundColor: ['.panel', 'background'], textColor: ['.chead em', 'color'] },
  'meeting-accent': { backgroundColor: ['.panel', 'background'], textColor: ['#focus .k.v', 'color'] },
  'text-on-stage': { backgroundColor: ['html', 'background'], textColor: ['#labels', 'color'] },
  'zone-ok': { backgroundColor: ['.st', 'background'], textColor: ['.st.l2 b', 'color'] },
  'quiet-text': { backgroundColor: ['.panel', 'background'], textColor: ['.h small', 'color'] },
};
