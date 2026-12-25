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
  /** Its place in the test, in one series with the record events. */
  seq?: number;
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
  /** The field a field assignment assigned and the value it got (capability `capturedAssignedField`, AL Runner PR 10790). */
  field?: { id: number; name: string };
  fieldValue?: unknown;
  /** Set when the field's value could not be read (Blob, Media); `fieldValue` is null then. */
  fieldCaptureError?: string;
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

/** A table, or a field of one. */
export interface RecordNamed { id: number; name: string }

/** What every record event has: its place in the test (`seq` is shared with the captures) and, with a source, in the code. */
interface RecordEventBase {
  seq: number;
  /** Absolute, forward slashes. The test runner's own events have none. */
  file?: string;
  line?: number;
  column?: number;
  scopeName?: string;
  /** The record variable. A load in a compound `until` condition has none. */
  variableName?: string;
  statementId?: number;
  loop?: number;
  iteration?: number;
  /** A row of the test runner, or a read the platform did behind a statement. */
  inDependency?: boolean;
}

interface RecordRowEvent extends RecordEventBase {
  table: RecordNamed;
  temporary: boolean;
  /** The primary key of the row. A Next that finds nothing has none. */
  key?: (RecordNamed & { value: unknown })[];
}

export type RecordWriteOperation = 'insert' | 'modify' | 'delete' | 'rename' | 'modifyAll' | 'deleteAll' | 'truncate';

/** One write to a table (capability `recordWrites`). */
export interface RecordWrite extends RecordRowEvent {
  kind: 'write';
  operation: RecordWriteOperation;
  ok: boolean;
  runTrigger: boolean;
  /** The fields the write changed. An insert has no `before`. */
  fields?: (RecordNamed & { before?: unknown; after?: unknown })[];
  /** How many rows a modifyAll, deleteAll or truncate wrote; such a write has no `key`. */
  rows?: number;
  errorDeferred?: boolean;
  byPlatform?: boolean;
  /** Not every field or row of the write is in the event. */
  incomplete?: boolean;
  captureError?: string;
}

/** One row read into a record variable (capability `recordLoads`). No field values; on a failed Get `key` is the key asked for. */
export interface RecordLoad extends RecordRowEvent {
  kind: 'load';
  operation: 'load';
  found: boolean;
}

/** The end of a transaction (capability `recordTransactionEnds`). */
export interface RecordTransactionEnd extends RecordEventBase {
  kind: 'transactionEnd';
  operation: 'commit' | 'rollback';
  /** What ended it: statement, assertError, guardedRun, ... */
  by?: string;
  /** On a rollback: the `seq` of each write it took back. */
  undone?: number[];
  undoneIncomplete?: boolean;
}

export type RecordEvent = RecordWrite | RecordLoad | RecordTransactionEnd;

/** The record events of one test, in the order they ran, and what the runner cut. Sent on a request with `recordEvents`. */
export interface TestRecordEvents {
  recordEvents?: RecordEvent[];
  recordEventsTruncated?: boolean;
  recordLoadsTruncated?: boolean;
  transactionEndsTruncated?: boolean;
}

export interface TestEvent extends TestRecordEvents {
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

/** A dependency the runner left out of a run, with its reason. */
export interface SkippedDependency {
  id?: string;
  name: string;
  publisher: string;
  version: string;
  reason: string;
}

/** The runner's note on a test whose result depends on the test order. `name` is `Codeunit<id>.<method>`. */
export interface OrderHint {
  name: string;
  orderHint: string;
}

export interface Summary {
  type: 'summary';
  exitCode: number;
  passed: number;
  failed: number;
  errors: number;
  total: number;
  cached?: boolean;
  /** The compile reused what the last one built. */
  incremental?: boolean;
  /** Where the time went, in ms per phase, with `workspaceCache` saying how the workspace was compiled. */
  timings?: { [part: string]: unknown };
  wallSeconds?: number;
  /** The seed of the run, and where it came from. */
  seed?: number;
  seedSource?: string;
  cancelled?: boolean;
  changedFiles?: string[];
  compilationErrors?: { file: string; errors: string[] }[];
  coverage?: FileCoverage[];
  skippedDependencies?: SkippedDependency[];
  orderHints?: OrderHint[];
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
