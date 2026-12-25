import * as path from 'path';
import { ExecutionEngine, RunTestsRequest, ExecuteScratchRequest } from './executionEngine';
import { ExecutionResult, RunTimings, TestResult } from '../runner/outputParser';
import { TestEvent, TestFrame, FileCoverage, ProtocolLine, SkippedDependency, OrderHint } from './protocolV2Types';
import { v2ToV1Captured } from './captureValueAdapter';
import { normalizeExecuteResponse, recordEventsOf } from './upstreamExecuteNormalizer';
import { statementFiles, lineCoverage } from './coverageModel';
import { classifyTest, failureFrame } from '../runner/testOutcome';
import { parseCompileErrors } from '../output/compileProblems';
import { ListedTest } from '../testing/testDiscovery';
import { CANCELLED_UNSENT } from './serverProcess';

const STATUS_MAP: Record<string, 'passed' | 'failed' | 'errored'> = {
  pass: 'passed',
  fail: 'failed',
  error: 'errored',
};

/** A runner with any of these takes the `recordEvents` request flag. */
export const RECORD_CAPABILITIES =['recordWrites', 'recordLoads', 'recordTransactionEnds'];

interface ServerProcessLike {
  send(payload: object, onEvent?: (event: any) => void): Promise<any>;
  cancel?(): Promise<void>;
  dispose(): Promise<void>;
  isHealthy?(): boolean;
  capabilities?(): Promise<ReadonlySet<string>>;
}

export class ServerExecutionEngine implements ExecutionEngine {
  /** The requests the runner has not answered yet. */
  private readonly running = new Set<Promise<unknown>>();
  /** Counts the cancels, so a run that was still reading the capabilities at one is not sent. */
  private cancels = 0;

  constructor(private readonly process: ServerProcessLike) {}

  async runTests(req: RunTestsRequest, onTest?: (event: TestEvent) => void, onPhase?: (phase: string) => void): Promise<ExecutionResult> {
    const startTime = Date.now();
    const payload: any = {
      command: 'runtests',
      sourcePaths: req.sourcePaths,
      captureValues: req.captureValues ?? true,
    };
    if (req.iterationTracking) { payload.iterationTracking = true; }
    // The full table, not "hit": the Test Explorer's coverage needs the statements that did not run.
    if (req.coverage) { payload.coverage = true; }
    if (req.perTestCoverage) { payload.perTestCoverage = true; }
    if (req.tdd) { payload.tdd = true; }
    if (req.stopAfterFirstFailure) { payload.stopAfterFirstFailure = true; }
    if (req.testTimeoutSecs) { payload.testTimeoutSecs = req.testTimeoutSecs; }
    if (req.seed !== undefined) { payload.seed = req.seed; }
    if (req.profile) { payload.profile = { path: req.profile.path, mode: 'instrumentation' }; }
    /** The selection: the tests themselves on a runner with `testsExact`, else the rest left out. */
    const select = (caps: ReadonlySet<string>) => {
      if (req.affectedOnly) {
        payload.affectedOnly = true;
        return;
      }
      if (req.testsExact?.length && caps.has('testsExact')) {
        payload.testsExact = req.testsExact;
      } else if (req.excludeTestsExact?.length) {
        payload.excludeTestsExact = req.excludeTestsExact;
      } else {
        return;
      }
      if (req.runSelectedOnly) { payload.runSelectedOnly = true; }
    };

    const testEvents: TestEvent[] = [];
    const onEvent = (event: ProtocolLine) => {
      if (event.type === 'test') {
        Object.assign(event, recordEventsOf(event));
        testEvents.push(event);
        if (onTest) { onTest(event); }
      } else if (event.type === 'phase') {
        onPhase?.(event.phase);
      }
    };

    let response: any;
    try {
      response = await this.request(payload, onEvent, caps => {
        if (onPhase && caps.has('announcePhases')) { payload.announcePhases = true; }
        select(caps);
      });
    } catch (err: any) {
      return failureResult(err.message ?? String(err), startTime, 'test');
    }

    if (response.error && typeof response.error === 'string') {
      return failureResult(response.error, startTime, 'test');
    }
    if (response.type !== 'summary') {
      return failureResult('AL Runner answered runTests without a summary line.', startTime, 'test');
    }

    // A capture carries its file; a runner from before AL Runner #9986 leaves it to the coverage table.
    const files = statementFiles(Array.isArray(response.coverage) ? response.coverage : undefined);
    for (const e of testEvents) {
      for (const cv of e.capturedValues ?? []) { cv.alSourceFile ??= cv.file ?? files.get(cv.statementId); }
    }
    const tests = testEvents.map(e => this.mapTestEvent(e));
    const compileErrors = parseCompileErrors(response.compilationErrors);
    const skippedDependencies = entriesOf<SkippedDependency>(response.skippedDependencies, ['name', 'version', 'publisher', 'reason']);
    const orderHints = entriesOf<OrderHint>(response.orderHints, ['name', 'orderHint']);
    return {
      mode: 'test',
      tests,
      testEvents,
      // Flattened across tests for the consumers that paint one result.
      messages: tests.flatMap(t => t.messages ?? []),
      // The log and the status bar read the errors here, as the runner wrote them.
      stderrOutput: compileErrors.length > 0 ? response.compilationErrors.flatMap((e: any) => e?.errors ?? []) : [],
      ...(compileErrors.length > 0 && { compileErrors }),
      ...(Array.isArray(response.warnings) && { warnings: response.warnings.filter((w: unknown) => typeof w === 'string') }),
      ...(skippedDependencies && { skippedDependencies }),
      ...(orderHints && { orderHints }),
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
      ...(Array.isArray(response.perTestCoverage) && { perTestCoverage: response.perTestCoverage }),
      ...(Array.isArray(response.profile?.files) && { profileFiles: response.profile.files.filter((f: unknown) => typeof f === 'string') }),
      exitCode: response.exitCode ?? 0,
      durationMs: Date.now() - startTime,
      capturedValues: tests.flatMap(t =>
        (t.capturedValues ?? []).map(cv => v2ToV1Captured(cv))),
      cached: response.cached ?? false,
      ...(Number.isInteger(response.seed) && { seed: response.seed }),
      ...timingsOf(response),
      cancelled: response.cancelled === true,
      // The loops stay on each test line: a value bucket holds one test's.
      iterations: [],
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
    // The full table, not "hit": the scratch gutters and the dimming need the statements that did not run.
    payload.coverage = true;
    const inlineFile = req.inlineCode !== undefined ? req.filePath : undefined;
    return this.executeSingle(payload, startTime, 'scratch', inlineFile);
  }

  /** Not tracked: a stop does not wait for a listing. */
  async listTests(sourcePaths: string[]): Promise<ListedTest[] | undefined> {
    try {
      if (!(await this.capabilities()).has('listTests')) { return undefined; }
      const res = await this.process.send({ command: 'listTests', sourcePaths });
      return res?.type === 'tests' && Array.isArray(res.tests) ? res.tests : undefined;
    } catch {
      return undefined;
    }
  }

  isHealthy(): boolean {
    return this.process.isHealthy?.() ?? true;
  }

  async cancel(): Promise<void> {
    this.cancels++;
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

  /** What the runner says it knows; none when the process cannot ask. */
  private capabilities(): Promise<ReadonlySet<string>> {
    return this.process.capabilities?.() ?? Promise.resolve(new Set());
  }

  /** Sends once the capabilities are read. Tracked from the start, so a stop meanwhile still waits, and a run cancelled meanwhile is not sent. */
  private request(payload: any, onEvent?: (event: ProtocolLine) => void, prepare?: (caps: ReadonlySet<string>) => void): Promise<any> {
    const cancels = this.cancels;
    return this.track(this.capabilities().then(caps => {
      if (cancels !== this.cancels) { throw new Error(CANCELLED_UNSENT); }
      // ponytail: asked for with every capturing run; a setting of its own if the events prove too heavy.
      if (payload.captureValues && RECORD_CAPABILITIES.some(c => caps.has(c))) { payload.recordEvents = true; }
      prepare?.(caps);
      return onEvent ? this.process.send(payload, onEvent) : this.process.send(payload);
    }));
  }

  private track<T>(request: Promise<T>): Promise<T> {
    this.running.add(request);
    const done = () => { this.running.delete(request); };
    request.then(done, done);
    return request;
  }

  private async executeSingle(payload: any, startTime: number, mode: 'test' | 'scratch', inlineFile?: string): Promise<ExecutionResult> {
    let response: any;
    try {
      response = await this.request(payload);
    } catch (err: any) {
      return failureResult(err.message ?? String(err), startTime, mode);
    }
    if (response.error) {
      return failureResult(response.error, startTime, mode);
    }
    if (inlineFile) { retargetInline(response, inlineFile); }
    const rawTests: any[] = response.tests ?? [];
    const tests: TestResult[] = rawTests.map((t: any) => this.mapV1Test(t, inlineFile));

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

    // As in runTests: the capture's own file, else the one of its statement.
    const coverageV2: FileCoverage[] | undefined = Array.isArray(response.coverage) ? response.coverage : undefined;
    const files = statementFiles(coverageV2);
    for (const t of rawTests) {
      for (const cv of t.capturedValues ?? []) { cv.alSourceFile ??= cv.file ?? files.get(cv.statementId); }
    }

    const norm = normalizeExecuteResponse(response);
    // A runner with executeCompilationErrors sends them; the raw text names the temp Inline.al, so the log gets the parsed error.
    const compileErrors = parseCompileErrors(response.compilationErrors);
    return {
      mode,
      tests,
      messages: norm.messages.length > 0 ? norm.messages : (response.messages ?? []),
      stderrOutput: compileErrors.length > 0
        ? compileErrors.map(e => `${path.basename(e.file)}(${e.line},${e.column}): ${e.message}`)
        : response.exitCode === 3 ? ['The code does not compile.'] : [],
      ...(compileErrors.length > 0 && { compileErrors }),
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
      alSourceLine: undefined,
      alSourceColumn: undefined,
      stackFrames: event.stackFrames ?? undefined,
      messages: event.messages?.map((m: any) => (typeof m === 'string' ? m : m?.text ?? '')),
      capturedValues: event.capturedValues ?? undefined,
      ...recordEventsOf(event),
    };
  }

  /** The position is the first frame in the scratch file: the failure there, or the call that led out of it. */
  private mapV1Test(t: any, scratchFile: string | undefined): TestResult {
    const frames: TestFrame[] = t.frames ?? [];
    const frame = scratchFile ? failureFrame(frames.filter(f => f.file === scratchFile)) : undefined;
    return {
      name: t.name,
      status: STATUS_MAP[t.status] ?? 'errored',
      durationMs: t.durationMs ?? undefined,
      message: t.message ?? undefined,
      stackTrace: t.stackTrace ?? undefined,
      alSourceLine: frame?.line,
      alSourceColumn: frame?.column,
      ...recordEventsOf(t),
    };
  }
}

/** The file the runner writes inline `code` to. Line numbers in it are those of the code. */
const INLINE_FILE = /[\\/]al-runner-execute-[^\\/]+[\\/]Inline\.al$/;

/** Points every `file` of an inline run at the scratch file the code came from. */
function retargetInline(node: any, scratchFile: string): void {
  if (node === null || typeof node !== 'object') { return; }
  if (typeof node.file === 'string' && INLINE_FILE.test(node.file)) { node.file = scratchFile; }
  for (const child of Object.values(node)) { retargetInline(child, scratchFile); }
}

/** The entries of a summary list whose `fields` are all strings; undefined when there is none. */
function entriesOf<T>(sent: unknown, fields: (keyof T & string)[]): T[] | undefined {
  if (!Array.isArray(sent)) { return undefined; }
  const kept = sent.filter(e => e !== null && typeof e === 'object' && fields.every(f => typeof e[f] === 'string'));
  return kept.length > 0 ? kept : undefined;
}

const TIMING_KEYS =['setupMs', 'compileMs', 'engineMs', 'baselineMs', 'testsMs', 'coverageMs'] as const;

/** The `timings` of a summary, numbers only; nothing when the runner sent none. */
function timingsOf(response: any): { timings?: RunTimings } {
  const sent = response.timings;
  if (sent === null || typeof sent !== 'object') { return {}; }
  const timings: RunTimings = {};
  for (const key of TIMING_KEYS) {
    if (Number.isFinite(sent[key])) { timings[key] = sent[key]; }
  }
  if (Number.isFinite(response.wallSeconds)) { timings.wallMs = response.wallSeconds * 1000; }
  const compile = response.cached === true ? 'cached'
    : response.incremental === true ? 'incremental'
    : typeof sent.workspaceCache === 'string' ? sent.workspaceCache : undefined;
  if (compile) { timings.compile = compile; }
  return { timings };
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
