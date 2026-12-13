/** What an AL Runner v3 `test` line means for the user. */

import { TestFrame } from '../execution/protocolV2Types';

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
