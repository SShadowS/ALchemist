/** What an AL Runner v3 `test` line means for the user. */

import { TestFrame } from '../execution/protocolV2Types';
import { RunTimings } from './outputParser';

export type TestState = 'passed' | 'failed' | 'errored' | 'timedOut' | 'notRun' | 'skipped';

export interface TestOutcome {
  state: TestState;
  /** A pass that ran through an assumption the runner has not checked against BC. */
  flagged: boolean;
  /** Why the test was not run or skipped. */
  reason: string | undefined;
}

interface TestLineLike {
  status?: string;
  notRun?: boolean;
  skipped?: boolean;
  flagged?: boolean;
  clock?: string;
  message?: string;
}

/** v3 sends every not-run test as `status: "error"`; `notRun` and `clock` say which kind. */
export function classifyTest(line: TestLineLike): TestOutcome {
  const flagged = line.flagged === true;
  if (line.status === 'pass') { return { state: 'passed', flagged, reason: undefined }; }
  if (line.status === 'skipped' || line.skipped) { return { state: 'skipped', flagged, reason: line.message }; }
  if (line.notRun) {
    return line.clock
      ? { state: 'timedOut', flagged, reason: line.message }
      : { state: 'notRun', flagged, reason: line.message };
  }
  if (line.status === 'fail') { return { state: 'failed', flagged, reason: undefined }; }
  return { state: 'errored', flagged, reason: undefined };
}

/** The innermost frame that can be opened: it has a file and a line, and is not inside a package. */
export function failureFrame(frames: readonly TestFrame[] | undefined): TestFrame | undefined {
  return frames?.find(f => f.file && f.line !== undefined && !f.file.includes('!/'));
}

interface CountsLike {
  passed?: number;
  failed?: number;
  notRun?: number;
  skipped?: number;
  flagged?: number;
}

/** "5 passed (3 flagged), 0 failed, 2 not run, 1 skipped". Zero not-run, skipped and flagged are left out. */
export function countsLine(s: CountsLike): string {
  const parts = [
    `${s.passed ?? 0} passed${s.flagged ? ` (${s.flagged} flagged)` : ''}`,
    `${s.failed ?? 0} failed`,
  ];
  if (s.notRun) { parts.push(`${s.notRun} not run`); }
  if (s.skipped) { parts.push(`${s.skipped} skipped`); }
  return parts.join(', ');
}

const TIMING_PARTS = [
  ['setup', 'setupMs'], ['engine', 'engineMs'], ['baseline', 'baselineMs'],
  ['tests', 'testsMs'], ['coverage', 'coverageMs'], ['total', 'wallMs'],
] as const;

/** "Compile 41.2 s (built), setup 0.4 s, tests 1.9 s, total 43.9 s". Parts that are missing or round to 0.0 s are left out. */
export function timingsLine(t: RunTimings | undefined): string | undefined {
  if (!t) { return undefined; }
  const seconds = (ms: number | undefined) => {
    const s = typeof ms === 'number' && Number.isFinite(ms) ? (ms / 1000).toFixed(1) : '0.0';
    return s === '0.0' ? undefined : `${s} s`;
  };
  const compile = seconds(t.compileMs);
  const parts: string[] = [];
  if (compile) {
    parts.push(`compile ${compile}${t.compile ? ` (${t.compile})` : ''}`);
  } else if (t.compile === 'cached') {
    parts.push('compile cached');
  }
  for (const [label, key] of TIMING_PARTS) {
    const s = seconds(t[key]);
    if (s) { parts.push(`${label} ${s}`); }
  }
  if (parts.length === 0) { return undefined; }
  const line = parts.join(', ');
  return line[0].toUpperCase() + line.slice(1);
}
