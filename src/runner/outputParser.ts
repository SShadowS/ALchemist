import { IterationData } from '../iteration/types';

/** The result of one run, as the editor, the output panel and the Test Explorer read it. */

export interface TestResult {
  name: string;
  status: 'passed' | 'failed' | 'errored';
  durationMs: number | undefined;
  message: string | undefined;
  stackTrace: string | undefined;
  alSourceLine: number | undefined;    // 1-based line in AL source
  alSourceColumn: number | undefined;  // 1-based column in AL source

  /** AL source file of the deepest user frame. v3 does not send it yet (AL Runner #9985). */
  alSourceFile?: string;

  errorKind?: import('../execution/protocolV2Types').AlErrorKind;

  stackFrames?: import('../execution/protocolV2Types').AlStackFrame[];

  /** Message() output of the test, as texts. */
  messages?: string[];

  capturedValues?: import('../execution/protocolV2Types').CapturedValue[];
}

export interface CapturedValue {
  scopeName: string;
  sourceFile: string;
  variableName: string;
  value: string;
  statementId: number;
}

/** Line coverage of one file, derived from the runner's statement table (`lineCoverage`). */
export interface CoverageEntry {
  className: string;
  filename: string;
  lineRate: number;
  lines: Array<{ number: number; hits: number }>;
}

export interface RunSummary {
  passed: number;
  failed: number;
  /** v3: the same number as `notRun`. */
  errors: number;
  total: number;
  notRun?: number;
  skipped?: number;
  flagged?: number;
  /** An `affectedOnly` run: how many tests ran, and how many were skipped as unaffected. */
  affected?: { ran: number; skipped: number; skippedFailing: number };
}

export interface ExecutionResult {
  mode: 'test' | 'scratch';
  tests: TestResult[];
  messages: string[];
  stderrOutput: string[];
  summary: RunSummary | undefined;
  /** Per line: scratch gutters, dimming and the coverage percentage read this. */
  coverage: CoverageEntry[];
  exitCode: number;
  durationMs: number;
  capturedValues: CapturedValue[];
  cached: boolean;
  iterations: IterationData[];

  /** Scopes whose loops could not be tracked. */
  unresolvedScopes?: string[];
  /** Message records with their statement, for exact placement. */
  structuredMessages?: import('../execution/protocolV2Types').UpstreamMessage[];

  /** The `test` lines of a runTests run, as the runner sent them. */
  testEvents?: import('../execution/protocolV2Types').TestEvent[];

  /** True when a cancel stopped the run. */
  cancelled?: boolean;

  /** Set when the apps did not compile: no test ran. */
  compileErrors?: import('../output/compileProblems').CompileError[];

  /** Per statement, as the runner sent it: the Test Explorer's coverage and every position lookup read this. */
  coverageV2?: import('../execution/protocolV2Types').FileCoverage[];

  /** Per test, the statements it ran. Only when the run asked for it. */
  perTestCoverage?: import('../execution/protocolV2Types').TestCoverage[];
}
