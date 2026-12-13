/**
 * TypeScript types for AL.Runner protocol v2 (NDJSON streaming).
 *
 * Source of truth: `protocol-v2.schema.json` in the AL.Runner repo
 * (https://github.com/StefanMaron/BusinessCentral.AL.Runner — fork branch
 * `feat/alchemist-protocol-v1`).
 *
 * The wire shape is newline-delimited JSON. A `runtests` request emits
 * zero or more `TestEvent` lines, optional `Progress` lines, then exactly
 * one `Summary` line. `cancel` (and other commands) return a single
 * `Ack` line.
 */

export type TestStatus = 'pass' | 'fail' | 'error' | 'skipped';

/** One frame of a failed test (AL Runner #9985), innermost first. No file, line or column without a source. */
export interface TestFrame {
  /** `Object.Routine`. */
  name: string;
  objectType?: string;
  objectId?: number;
  routine?: string;
  /** Absolute, forward slashes; `<package>!/<path>` inside a package. */
  file?: string;
  /** 1-based: where the statement starts. */
  line?: number;
  column?: number;
}

export interface CapturedValue {
  scopeName: string;
  /** Optional in protocol; emitter currently always populates. */
  objectName?: string;
  /**
   * Per-capture AL source file (relative path, forward-slash) — the file
   * that owns this capture's `objectName`. Resolved by the runner via its
   * SourceFileMapper. When present, ALchemist's inline-decoration filter
   * uses this directly; falls back to `objectName` (lossy) when this is undefined.
   */
  alSourceFile?: string;
  variableName: string;
  value: unknown;       // schema permits any JSON
  statementId: number;
  /** The file of its statement, absolute (AL Runner #9986). */
  file?: string;
  line?: number;
  /** #2056 upstream: the loop instance id and 1-based iteration this record
   * belongs to, absent when produced outside any loop. */
  loop?: number;
  iteration?: number;
  /** #2043 upstream: non-null when the value could not be read/rendered;
   * value is null and MUST NOT be shown as a genuine null. */
  captureError?: string;
}

/** #2056 upstream `execute` wire: one loop instance. Ids are integers unique per response. */
export interface UpstreamLoop {
  id: number;
  scope: string;
  file: string;
  line: number;
  column?: number;
  endLine: number;
  endColumn?: number;
  parentLoop?: number;
  parentIteration?: number;
  iterationCount?: number;   // omitted when `unsegmentable` present
  closedBy?: string;         // exit | scopeExit | unfinished
  unsegmentable?: string;    // stable code, e.g. emptyBody
  iterations: UpstreamIteration[];
}

export interface UpstreamIteration {
  index: number;             // 1-based
  statements: number[];      // statement-table id-space
  lines: number[];           // 1-based
}

export interface UpstreamMessage {
  text: string;
  scopeName?: string;
  statementId?: number;
  loop?: number;
  iteration?: number;
  /** Where its statement is (1-based). A statement with no place in a source has none. */
  file?: string;
  line?: number;
  column?: number;
}

export interface TestEvent {
  type: 'test';
  /** `Codeunit<id>.<method>`. Not the Test Explorer label. */
  name: string;
  codeunit?: number;
  codeunitName?: string;
  method?: string;
  status: TestStatus;
  /** Refused or timed out (`clock` says timed out). Sent with `status: "error"`. */
  notRun?: boolean;
  skipped?: boolean;
  flagged?: boolean;
  /** With `tdd`: the test ran a stub. `generatedStubs` are their declarations. */
  stubbed?: boolean;
  generatedStubs?: string[];
  clock?: string;
  durationMs?: number;
  message?: string;
  /** On a failed test, from a runner with AL Runner #9985. */
  frames?: TestFrame[];
  stackFrames?: string[];
  stackTrace?: string;
  /** The Message() calls of the test, tagged with statement, loop and iteration. */
  messages?: UpstreamMessage[];
  capturedValues?: CapturedValue[];
  loops?: UpstreamLoop[];
}

export interface FileCoverageLine {
  line: number;   // 1-based
  hits: number;   // SUMMED across statements on the same line, not max-1
}

/**
 * One statement from AL.Runner 2.7.0's per-statement coverage table.
 *
 * `id` shares an id-space with `CapturedValue.statementId` for the same
 * `scope`, which is what lets a captured value be placed at an exact
 * source position instead of being inferred from line ordering.
 * All positions are 1-based.
 */
export interface StatementRecord {
  id: number;
  scope: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  /** True per-statement count, aggregated across the run. */
  hits: number;
}

export interface FileCoverage {
  file: string;                // relative path, forward-slash
  /** v3 does not send `lines` or the two counts. */
  lines?: FileCoverageLine[];
  totalStatements?: number;
  hitStatements?: number;
  /** AL.Runner >= 2.7.0. Absent on older runners — see MIN_AL_RUNNER_VERSION. */
  statements?: StatementRecord[];
}

/** What one test ran: only the statements it ran, with its own hits. `test` is `Codeunit<id>.<method>`. */
export interface TestCoverage {
  test: string;
  coverage: FileCoverage[];
}

export interface Summary {
  type: 'summary';
  exitCode: number;
  passed: number;
  failed: number;
  errors: number;
  total: number;
  cached?: boolean;
  cancelled?: boolean;
  changedFiles?: string[];
  compilationErrors?: { file: string; errors: string[] }[];
  coverage?: FileCoverage[];
  /** Tolerated forward-compat fields. */
  [extra: string]: unknown;
}

export interface Ack {
  type: 'ack';
  command: string;
  noop?: boolean;
}

export interface Progress {
  type: 'progress';
  completed?: number;
  total?: number;
}

/** A runTests phase started (`announcePhases`): setup, compile, engine, baseline, tests or coverage. */
export interface Phase {
  type: 'phase';
  phase: string;
  incremental?: boolean;
}

export type ProtocolLine = TestEvent | Summary | Ack | Progress | Phase;

/**
 * Type guard: is this parsed JSON object a v2 protocol line?
 *
 * v1 servers emit a single line that is NOT shaped as one of the above
 * (no `type` discriminator). Returning `false` here is the v1 fallback
 * trigger.
 */
export function isProtocolV2Line(value: unknown): value is ProtocolLine {
  if (typeof value !== 'object' || value === null) { return false; }
  const t = (value as { type?: unknown }).type;
  return t === 'test' || t === 'summary' || t === 'ack' || t === 'progress';
}
