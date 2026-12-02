import { ExecutionEngine, RunTestsRequest, ExecuteScratchRequest } from './executionEngine';
import { ExecutionResult, TestResult } from '../runner/outputParser';
import { TestEvent, FileCoverage, ProtocolLine } from './protocolV2Types';
import { v2ToV1Captured } from './captureValueAdapter';
import { normalizeExecuteResponse, adaptUpstreamLoop } from './upstreamExecuteNormalizer';
import { statementFiles, lineCoverage } from './coverageModel';
import { classifyTest } from '../runner/testOutcome';

const STATUS_MAP: Record<string, 'passed' | 'failed' | 'errored'> = {
  pass: 'passed',
  fail: 'failed',
  error: 'errored',
};

interface ServerProcessLike {
  send(payload: object, onEvent?: (event: any) => void): Promise<any>;
  cancel?(): Promise<void>;
  dispose(): Promise<void>;
  isHealthy?(): boolean;
}

export class ServerExecutionEngine implements ExecutionEngine {
  /** The requests the runner has not answered yet. */
  private readonly running = new Set<Promise<unknown>>();

  constructor(private readonly process: ServerProcessLike) {}

  async runTests(req: RunTestsRequest, onTest?: (event: TestEvent) => void): Promise<ExecutionResult> {
    const startTime = Date.now();
    const payload: any = {
      command: 'runtests',
      sourcePaths: req.sourcePaths,
      captureValues: req.captureValues ?? true,
    };
    if (req.iterationTracking) { payload.iterationTracking = true; }
    // The full table, not "hit": the Test Explorer's coverage needs the statements that did not run.
    if (req.coverage) { payload.coverage = true; }
    if (req.affectedOnly) {
      payload.affectedOnly = true;
    } else if (req.excludeTestsExact?.length) {
      payload.excludeTestsExact = req.excludeTestsExact;
      if (req.runSelectedOnly) { payload.runSelectedOnly = true; }
    }

    const testEvents: TestEvent[] = [];
    const onEvent = (event: ProtocolLine) => {
      if (event.type === 'test') {
        testEvents.push(event);
        if (onTest) { onTest(event); }
      }
    };

    let response: any;
    try {
      response = await this.track(this.process.send(payload, onEvent));
    } catch (err: any) {
      return failureResult(err.message ?? String(err), startTime, 'test');
    }

    if (response.error && typeof response.error === 'string') {
      return failureResult(response.error, startTime, 'test');
    }
    if (response.type !== 'summary') {
      return failureResult('AL Runner answered runTests without a summary line.', startTime, 'test');
    }

    // A v3 capture has no file (AL Runner #9986): the coverage table of the summary has it.
    const files = statementFiles(Array.isArray(response.coverage) ? response.coverage : undefined);
    for (const e of testEvents) {
      for (const cv of e.capturedValues ?? []) { cv.alSourceFile ??= files.get(cv.statementId); }
    }
    // ponytail: the loops of every test are loaded together; filter by active test if that gets noisy.
    const iterations = testEvents.flatMap((e, i) =>
      (e.loops ?? []).map(l => adaptUpstreamLoop(l, e.capturedValues ?? [], [], `${i}.`)));

    const tests = testEvents.map(e => this.mapTestEvent(e));
    return {
      mode: 'test',
      tests,
      testEvents,
      // Flattened across tests for the consumers that paint one result.
      messages: tests.flatMap(t => t.messages ?? []),
      stderrOutput: [],
      summary: {
        passed: response.passed ?? 0,
        failed: response.failed ?? 0,
        errors: response.errors ?? 0,
        total: response.total ?? 0,
        notRun: response.notRun ?? 0,
        skipped: response.skipped ?? 0,
        flagged: response.flagged ?? 0,
        ...(response.selection?.mode === 'affected' ? {
          affected: {
            ran: response.selection.ran ?? 0,
            skipped: response.selection.skipped ?? 0,
            skippedFailing: response.selection.skippedFailing ?? 0,
          },
        } : {}),
      },
      coverage: lineCoverage(Array.isArray(response.coverage) ? response.coverage : undefined),
      coverageV2: Array.isArray(response.coverage) ? (response.coverage as FileCoverage[]) : undefined,
      exitCode: response.exitCode ?? 0,
      durationMs: Date.now() - startTime,
      capturedValues: tests.flatMap(t =>
        (t.capturedValues ?? []).map(cv => v2ToV1Captured(cv, t.alSourceFile))),
      cached: response.cached ?? false,
      cancelled: response.cancelled === true,
      protocolVersion: typeof response.protocolVersion === 'number' ? response.protocolVersion : undefined,
      iterations,
    };
  }

  async executeScratch(req: ExecuteScratchRequest): Promise<ExecutionResult> {
    const startTime = Date.now();
    const payload: any = {
      command: 'execute',
      captureValues: req.captureValues ?? true,
    };
    if (req.inlineCode !== undefined) { payload.code = req.inlineCode; }
    if (req.sourcePaths !== undefined) { payload.sourcePaths = req.sourcePaths; }
    if (req.iterationTracking) { payload.iterationTracking = true; }
    // `execute` takes true or false only (AL Runner #9983).
    payload.coverage = true;
    return this.executeSingle(payload, startTime, 'scratch');
  }

  isHealthy(): boolean {
    return this.process.isHealthy?.() ?? true;
  }

  async cancel(): Promise<void> {
    if (this.process.cancel) {
      await this.process.cancel();
    }
  }

  async stop(graceMs: number): Promise<boolean> {
    if (this.running.size === 0) { return true; }
    await this.cancel();
    let timer: NodeJS.Timeout | undefined;
    const ended = await Promise.race([
      Promise.allSettled([...this.running]).then(() => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), graceMs); }),
    ]);
    clearTimeout(timer);
    return ended;
  }

  async dispose(): Promise<void> {
    await this.process.dispose();
  }

  private track<T>(request: Promise<T>): Promise<T> {
    this.running.add(request);
    const done = () => { this.running.delete(request); };
    request.then(done, done);
    return request;
  }

  private async executeSingle(payload: any, startTime: number, mode: 'test' | 'scratch'): Promise<ExecutionResult> {
    let response: any;
    try {
      response = await this.track(this.process.send(payload));
    } catch (err: any) {
      return failureResult(err.message ?? String(err), startTime, mode);
    }
    if (response.error) {
      return failureResult(response.error, startTime, mode);
    }
    const rawTests: any[] = response.tests ?? [];
    const tests: TestResult[] = rawTests.map((t: any) => this.mapV1Test(t));

    const summary = response.summary ?? (
      (response.passed !== undefined || response.total !== undefined)
        ? {
            passed: response.passed ?? 0,
            failed: response.failed ?? 0,
            errors: response.errors ?? 0,
            total: response.total ?? 0,
          }
        : undefined
    );

    // As in runTests: the coverage table is the only place a capture's file is.
    const coverageV2: FileCoverage[] | undefined = Array.isArray(response.coverage) ? response.coverage : undefined;
    const files = statementFiles(coverageV2);
    for (const t of rawTests) {
      for (const cv of t.capturedValues ?? []) { cv.alSourceFile ??= files.get(cv.statementId); }
    }

    const norm = normalizeExecuteResponse(response);
    if (norm.conflict) {
      console.warn('ALchemist: response carried both upstream loops and fork iterations; using upstream.');
    }
    return {
      mode,
      tests,
      messages: norm.messages.length > 0 ? norm.messages : (response.messages ?? []),
      stderrOutput: [],
      summary,
      coverage: lineCoverage(coverageV2),
      coverageV2,
      exitCode: response.exitCode ?? 0,
      durationMs: Date.now() - startTime,
      capturedValues: norm.capturedValues.length > 0 ? norm.capturedValues : (response.capturedValues ?? []),
      cached: response.cached ?? false,
      iterations: norm.iterations,
      unresolvedScopes: norm.unresolvedScopes.length > 0 ? norm.unresolvedScopes : undefined,
      structuredMessages: norm.structuredMessages.length > 0 ? norm.structuredMessages : undefined,
    };
  }

  private mapTestEvent(event: any): TestResult {
    const state = classifyTest(event).state;
    return {
      // The procedure name: what the Test Explorer, the output and the decorations key on.
      name: event.method ?? event.name,
      // ponytail: not run, skipped and timed out all show as errored outside the Test Explorer.
      status: state === 'passed' || state === 'failed' ? state : 'errored',
      durationMs: event.durationMs ?? undefined,
      message: event.message ?? undefined,
      stackTrace: event.stackTrace ?? undefined,
      alSourceLine: event.alSourceLine ?? undefined,
      alSourceColumn: event.alSourceColumn ?? undefined,
      alSourceFile: event.alSourceFile ?? undefined,
      errorKind: event.errorKind ?? undefined,
      stackFrames: event.stackFrames ?? undefined,
      messages: event.messages ?? undefined,
      capturedValues: event.capturedValues ?? undefined,
    };
  }

  private mapV1Test(t: any): TestResult {
    return {
      name: t.name,
      status: STATUS_MAP[t.status] ?? 'errored',
      durationMs: t.durationMs ?? undefined,
      message: t.message ?? undefined,
      stackTrace: t.stackTrace ?? undefined,
      alSourceLine: t.alSourceLine ?? undefined,
      alSourceColumn: t.alSourceColumn ?? undefined,
    };
  }
}

function failureResult(message: string, startTime: number, mode: 'test' | 'scratch'): ExecutionResult {
  return {
    mode,
    tests: [],
    messages: [],
    stderrOutput: [message],
    summary: undefined,
    coverage: [],
    exitCode: 1,
    durationMs: Date.now() - startTime,
    capturedValues: [],
    cached: false,
    iterations: [],
  };
}
