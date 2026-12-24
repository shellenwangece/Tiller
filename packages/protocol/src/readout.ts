export const UNKNOWN_REASONS = [
  'not_connected',
  'not_supported',
  'stale',
  'no_data_yet',
  'parser_failed',
  'budget',
  'incomplete_origin',
  'out_of_view',
] as const;
export type UnknownReason = (typeof UNKNOWN_REASONS)[number];

export type SetupStep = { label: string; command?: string };

/** A number or text on screen is a value with its time, or unknown with a reason. Never 0 for unknown (R4). */
export type Readout<T> = { v: T; at: string } | { unknown: UnknownReason; fix?: SetupStep };

export const isUnknown = <T>(r: Readout<T>): r is Extract<Readout<T>, { unknown: UnknownReason }> => 'unknown' in r;
