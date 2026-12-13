import { ExecutionResult } from '../runner/outputParser';
import { TestEvent } from './protocolV2Types';

export interface RunTestsRequest {
  sourcePaths: string[];
  captureValues?: boolean;
  iterationTracking?: boolean;
  coverage?: boolean;
  /** Also what each test ran, for "which tests cover this". */
  perTestCoverage?: boolean;
  /** Tests to leave out, as `Codeunit<id>.<method>`. */
  excludeTestsExact?: string[];
  /** Run only the selected tests, not the rest of their codeunits. */
  runSelectedOnly?: boolean;
  /** Run only the test codeunits a change since the last such run can affect. Not with a selection. */
  affectedOnly?: boolean;
  /** Stub what the tests call and the apps do not declare yet, so the tests run. */
  tdd?: boolean;
}

export interface ExecuteScratchRequest {
  inlineCode?: string;
  filePath?: string;
  sourcePaths?: string[];
  captureValues?: boolean;
  iterationTracking?: boolean;
}

export interface ExecutionEngine {
  /** v2 callers may pass onTest to receive per-test events as they arrive. */
  runTests(req: RunTestsRequest, onTest?: (event: TestEvent) => void): Promise<ExecutionResult>;
  executeScratch(req: ExecuteScratchRequest): Promise<ExecutionResult>;
  isHealthy(): boolean;
  /** Fire-and-forget cancellation of the in-flight runtests. No-op if none. */
  cancel(): Promise<void>;
  /** Cancels what is running. False when it has not ended after `graceMs`: the caller then kills the runner. */
  stop(graceMs: number): Promise<boolean>;
  dispose(): Promise<void>;
}
