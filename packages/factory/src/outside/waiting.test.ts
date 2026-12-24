// What counts as waiting and looking again (REQ-677): the rule of tokenlib.py, split by the kind of command.
import { describe, expect, test } from 'vitest';
import { waitKind, weigh } from './waiting.ts';

const bash = (command: string): string | undefined => waitKind('Bash', { command });

describe('waiting', () => {
  test('the kind of command behind a wait', () => {
    expect(bash('until [ -f done ]; do sleep 5; done')).toBe('loop with sleep');
    expect(bash('sleep 300; tail -3 run.err')).toBe('sleep, then look');
    expect(bash('tail -f run.log')).toBe('tail -f');
    expect(bash('cat /tmp/tasks/a1.output')).toBe('output file of a command');
    expect(waitKind('TaskOutput', {})).toBe('output of a background command');
  });
  test('a run of the check is no waiting, nor is reading code', () => {
    expect(bash('sleep 5; scripts/gate.sh')).toBeUndefined();
    expect(bash('tail -20 src/a.ts')).toBeUndefined();
    expect(waitKind('Read', { file_path: '/w/a.output' })).toBeUndefined();
  });
  test('tokens weigh as in the daily account', () => {
    expect(weigh({ cache_read_input_tokens: 100, cache_creation_input_tokens: 4, input_tokens: 2, output_tokens: 1 })).toBe(22);
  });
});
