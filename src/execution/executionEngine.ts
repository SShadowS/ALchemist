import { ExecutionResult } from '../runner/outputParser';
import { TestEvent } from './protocolV2Types';
import { ListedTest } from '../testing/testDiscovery';

export interface RunTestsRequest {
  sourcePaths: string[];
  captureValues?: boolean;
  iterationTracking?: boolean;
  coverage?: boolean;
  /** Also what each test ran, for "which tests cover this". */
  perTestCoverage?: boolean;
  /** The selected tests, as `Codeunit<id>.<method>`: sent on a runner with `testsExact`. */
  testsExact?: string[];
  /** Tests to leave out, as `Codeunit<id>.<method>`. */
  excludeTestsExact?: string[];
  /** Run only the selected tests, not the rest of their codeunits. */
  runSelectedOnly?: boolean;
  /** Run only the test codeunits a change since the last such run can affect. Not with a selection. */
  affectedOnly?: boolean;
  /** Stub what the tests call and the apps do not declare yet, so the tests run. */
  tdd?: boolean;
  /** After a failure, leave out the later tests of the same codeunit. */
  stopAfterFirstFailure?: boolean;
  /** Time limit per test in seconds, of CPU time. Unset: the runner's own. */
  testTimeoutSecs?: number;
  /** The seed of an earlier run, a whole number from 0 to 2147483647: the run draws the same Random and Guids. */
  seed?: number;
  /** Write an instrumentation profile to `path`, which must end in `.alcpuprofile`. */
  profile?: { path: string };
}

export interface ExecuteScratchRequest {
  inlineCode?: string;
  filePath?: string;
  sourcePaths?: string[];
  captureValues?: boolean;
  iterationTracking?: boolean;
}

export interface ExecutionEngine {
  /** `onTest` gets each test line as it arrives; `onPhase` each phase, on a runner that announces them. */
  runTests(req: RunTestsRequest, onTest?: (event: TestEvent) => void, onPhase?: (phase: string) => void): Promise<ExecutionResult>;
  executeScratch(req: ExecuteScratchRequest): Promise<ExecutionResult>;
  /** The tests of the apps as the runner lists them; undefined when it cannot. */
  listTests(sourcePaths: string[]): Promise<ListedTest[] | undefined>;
  isHealthy(): boolean;
  /** Fire-and-forget cancellation of the in-flight runtests. No-op if none. */
  cancel(): Promise<void>;
  /** Cancels what is running. False when it has not ended after `graceMs`: the caller then kills the runner. */
  stop(graceMs: number): Promise<boolean>;
  dispose(): Promise<void>;
}
