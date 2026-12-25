import * as vscode from 'vscode';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AlchemistTestController, RunListener, testItemId } from '../../src/testing/testController';
import { TestBucket } from '../../src/editor/decorations';
import { ExecutionEngine, RunTestsRequest, ExecuteScratchRequest } from '../../src/execution/executionEngine';
import { ExecutionResult } from '../../src/runner/outputParser';
import { TestEvent, FileCoverage as ProtoFileCoverage } from '../../src/execution/protocolV2Types';
import { WorkspaceModel } from '../../src/workspace/workspaceModel';
import { ListedTest } from '../../src/testing/testDiscovery';

const FIX = path.resolve(__dirname, '../../../test/fixtures');

/**
 * Stub engine: drives onTest synchronously through preset events, then
 * resolves with a preset summary. Captures cancel + the request payload.
 */
class StubEngine implements ExecutionEngine {
  public canceled = false;
  public lastReq: RunTestsRequest | undefined;
  public lastOnTest: ((e: TestEvent) => void) | undefined;
  public callCount = 0;
  public summaries: ExecutionResult[];
  public eventBatches: TestEvent[][];

  constructor(eventBatches: TestEvent[][] = [[]], summaries: ExecutionResult[] = [makeEmpty()]) {
    this.eventBatches = eventBatches;
    this.summaries = summaries;
  }

  /** Phase lines sent before the test lines of every call. */
  public phases: string[] = [];

  async runTests(req: RunTestsRequest, onTest?: (event: TestEvent) => void, onPhase?: (phase: string) => void): Promise<ExecutionResult> {
    const idx = this.callCount++;
    this.lastReq = req;
    this.lastOnTest = onTest;
    for (const p of this.phases) { onPhase?.(p); }
    const events = this.eventBatches[Math.min(idx, this.eventBatches.length - 1)] ?? [];
    if (onTest) {
      for (const ev of events) { onTest(ev); }
    }
    // Like the engine: the result carries the test lines it streamed.
    const summary = this.summaries[Math.min(idx, this.summaries.length - 1)] ?? makeEmpty();
    return { ...summary, testEvents: summary.testEvents ?? events };
  }
  async executeScratch(_req: ExecuteScratchRequest): Promise<ExecutionResult> {
    throw new Error('not used in tests');
  }
  async listTests(): Promise<undefined> { return undefined; }
  isHealthy(): boolean { return true; }
  async cancel(): Promise<void> { this.canceled = true; }
  async stop(): Promise<boolean> { return true; }
  async dispose(): Promise<void> { /* no-op */ }
}

function makeEmpty(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    mode: 'test',
    tests: [],
    messages: [],
    stderrOutput: [],
    summary: { passed: 0, failed: 0, errors: 0, total: 0 },
    coverage: [],
    exitCode: 0,
    durationMs: 1,
    capturedValues: [],
    cached: false,
    iterations: [],
    ...overrides,
  };
}

/**
 * Helper: build a controller wired to the multi-app fixture so the test
 * tree is populated. Returns the controller, the model, and the (mock-
 * specific) underlying controller object so tests can drive its
 * runHandler and read `__lastTestRun`.
 */
async function makeController(
  engine: StubEngine,
  listener?: Partial<RunListener>,
): Promise<{ controller: AlchemistTestController; model: WorkspaceModel; mockController: any; }> {
  const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
  await model.scan();
  const controller = new AlchemistTestController(() => engine, model, listener);
  await controller.refreshTestsFromModel(model);
  // Reach into the mock to retrieve the underlying controller. The mock
  // stores the most recently created controller's runProfile callback
  // and `__lastTestRun`. We need access to the controller object itself
  // — we get it via the private field on AlchemistTestController.
  const mockController = (controller as any).controller;
  return { controller, model, mockController };
}

/**
 * Drive the run-profile callback. Returns the run.
 */
async function triggerRun(
  mockController: any,
  request: vscode.TestRunRequest,
  token: vscode.CancellationToken,
): Promise<any> {
  const profile = mockController.__lastRunProfile;
  assert.ok(profile, 'run profile should have been registered by AlchemistTestController constructor');
  await profile.runHandler(request, token);
  return mockController.__lastTestRun;
}

/**
 * Walks the controller's app→codeunit→test tree and returns the unique
 * TestItem whose label matches `testName`. Throws on duplicate matches:
 * the multi-app fixture currently has no name collisions, but if a future
 * fixture introduces one, a silently-overwritten `found` would mask which
 * app's item the caller actually got — leading to flaky assertions. Failing
 * loudly forces the caller to disambiguate (typically by app id).
 */
function findTestItem(mockController: any, testName: string): vscode.TestItem | undefined {
  let found: vscode.TestItem | undefined;
  mockController.items.forEach((appItem: vscode.TestItem) => {
    appItem.children.forEach((cuItem: vscode.TestItem) => {
      cuItem.children.forEach((testItem: vscode.TestItem) => {
        if (testItem.label === testName) {
          if (found) {
            throw new Error(`Ambiguous test name: ${testName} exists in multiple apps`);
          }
          found = testItem;
        }
      });
    });
  });
  return found;
}

suite('TestController streaming (v2)', () => {

  test('streaming events fire run.passed/failed in declared order', async () => {
    const events: TestEvent[] = [
      { type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass', durationMs: 12 },
      { type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero', status: 'fail', durationMs: 7, message: 'expected 0 got 1' },
    ];
    // multi-app fixture order is [MainApp, MainApp.Test] (alphabetical).
    // Tests live only in MainApp.Test (the second app), so events must
    // fire during the second iteration when currentAppId matches the
    // test-owning app — otherwise resolveTestItemByName won't find them.
    const engine = new StubEngine([[], events], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);

    const tokenSrc = new vscode.CancellationTokenSource();
    const request = new vscode.TestRunRequest();
    const run = await triggerRun(mockController, request, tokenSrc.token);

    assert.strictEqual(run.passedCalls.length, 1, 'one passed event');
    assert.strictEqual(run.passedCalls[0].duration, 12);
    assert.strictEqual(run.passedCalls[0].item.label, 'ComputeDoubles');

    assert.strictEqual(run.failedCalls.length, 1, 'one failed event');
    assert.strictEqual(run.failedCalls[0].duration, 7);
    assert.strictEqual(run.failedCalls[0].item.label, 'ComputeZero');
    assert.strictEqual((run.failedCalls[0].message).message, 'expected 0 got 1');

    assert.strictEqual(run.ended, true, 'run.end() must be called');
  });

  test('Run All: every app is invoked once', async () => {
    const engine = new StubEngine([[], []], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    // multi-app fixture has 2 apps → 2 calls.
    assert.strictEqual(engine.callCount, 2);
  });

  test('Run with selection: only matching apps are processed', async () => {
    const engine = new StubEngine([[]], [makeEmpty()]);
    const { mockController, model } = await makeController(engine);

    // Pick the test app's items via the request.include.
    const testApp = model.getApps().find(a => a.name === 'MainApp.Test')!;
    const item = findTestItem(mockController, 'ComputeDoubles');
    assert.ok(item, 'expected ComputeDoubles test item');
    // Force the id to match the test app guid prefix.
    assert.ok(item.id.includes(testApp.id), `item id ${item.id} should include ${testApp.id}`);

    const request = new vscode.TestRunRequest([item]);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, request, tokenSrc.token);
    assert.strictEqual(engine.callCount, 1, 'only one app should be invoked');
  });

  test('a failed line with frames (AL Runner #9985): location at the innermost frame, each frame a link', async () => {
    const run = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero',
      status: 'fail', message: 'boom 5',
      frames: [
        { name: 'Lib.Boom', objectType: 'CodeUnit', objectId: 50000, routine: 'Boom', file: '/abs/Lib.al', line: 5, column: 9 },
        { name: 'A Tests.Fails', objectType: 'CodeUnit', objectId: 50001, routine: 'Fails', file: '/abs/Tests.al', line: 25, column: 9 },
      ],
      stackFrames: ['"Lib"(CodeUnit 50000).Boom line 2', '"A Tests"(CodeUnit 50001).Fails line 4'],
    });
    const msg: any = run.failedCalls[0].message;
    assert.strictEqual(msg.location.uri.fsPath, '/abs/Lib.al');
    assert.strictEqual(msg.location.range.start.line, 4);
    assert.strictEqual(msg.location.range.start.character, 8);
    assert.deepStrictEqual(msg.stackTrace.map((f: any) => [f.label, f.uri.fsPath, f.position.line, f.position.character]), [
      ['Lib.Boom', '/abs/Lib.al', 4, 8],
      ['A Tests.Fails', '/abs/Tests.al', 24, 8],
    ]);
  });

  test('a frame without a file, or inside a package, is a label only; the location skips it', async () => {
    const run = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero',
      status: 'fail', message: 'boom',
      frames: [
        { name: 'Sys.X', objectType: 'CodeUnit', routine: 'X' },
        { name: 'Base.Y', file: 'C:/p/Base.app!/src/Y.al', line: 3, column: 1 },
        { name: 'A Tests.Fails', file: '/abs/Tests.al', line: 25, column: 9 },
      ],
    });
    const msg: any = run.failedCalls[0].message;
    assert.deepStrictEqual(msg.stackTrace.map((f: any) => [f.label, f.uri?.fsPath, f.position?.line]), [
      ['Sys.X', undefined, undefined],
      ['Base.Y', undefined, undefined],
      ['A Tests.Fails', '/abs/Tests.al', 24],
    ]);
    assert.strictEqual(msg.location.uri.fsPath, '/abs/Tests.al');
  });

  test('a file in the coverage of two apps goes to run.addCoverage once, with the hits of both', async () => {
    const st = (line: number, hits: number) => ({ id: line, scope: 'S', line, column: 1, hits });
    // Run All over the 2 apps of the fixture: both results list the shared file, VS Code keeps one FileCoverage per file.
    const engine = new StubEngine(
      [[], []],
      [
        makeEmpty({ coverageV2: [{ file: 'src/A.al', statements: [st(1, 1), st(2, 0)] }, { file: 'src/B.al', statements: [st(1, 0)] }] }),
        makeEmpty({ coverageV2: [{ file: 'src/A.al', statements: [st(1, 0), st(2, 0)] }] }),
      ],
    );
    const { mockController, controller } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    const run = mockController.__lastTestRun;

    assert.deepStrictEqual(run.coverageCalls.map((fc: vscode.FileCoverage) => path.basename(fc.uri.fsPath)), ['A.al', 'B.al']);
    assert.strictEqual(run.coverageCalls[0].statementCoverage.covered, 1);
    assert.strictEqual(run.coverageCalls[0].statementCoverage.total, 2);
    assert.deepStrictEqual(controller.lastCoverage, run.coverageCalls);
  });

  test('cancellation: token.cancel() invokes engine.cancel()', async () => {
    const engine = new StubEngine([[]], [makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();

    // Cancel BEFORE the run finishes. Because StubEngine resolves
    // synchronously, we wire cancel into the engine's runTests entry by
    // overriding it to fire cancel mid-flight.
    const originalRunTests = engine.runTests.bind(engine);
    engine.runTests = async (req, onTest) => {
      tokenSrc.cancel();
      return originalRunTests(req, onTest);
    };

    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    assert.strictEqual(engine.canceled, true, 'engine.cancel() should be called via token forwarding');
  });

  /** Runs one event on the test-owning app and returns the run. */
  async function runOne(event: TestEvent): Promise<any> {
    const engine = new StubEngine([[], [event]], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);
    await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    return mockController.__lastTestRun;
  }

  test('an item is found by codeunit id and method, not by its label', async () => {
    const run = await runOne({ type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'anything', status: 'pass' });
    assert.strictEqual(run.passedCalls.length, 1);
    assert.strictEqual(run.passedCalls[0].item.label, 'ComputeDoubles');
  });

  test('the same method in another codeunit does not match', async () => {
    const run = await runOne({ type: 'test', codeunit: 50199, method: 'ComputeDoubles', name: 'x', status: 'pass' });
    assert.strictEqual(run.passedCalls.length, 0);
  });

  test('a result with no item is dropped: nothing is matched by label', async () => {
    const run = await runOne({ type: 'test', name: 'ComputeDoubles', status: 'pass' });
    assert.strictEqual(run.passedCalls.length, 0);
  });

  test('a test the runner refused is skipped with its reason, not errored', async () => {
    const run = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero',
      status: 'error', notRun: true, message: 'NotRun: out-of-scope: Foo',
    });
    assert.strictEqual(run.erroredCalls.length, 0);
    assert.strictEqual(run.skippedCalls.length, 1);
    assert.strictEqual(run.skippedCalls[0].item.label, 'ComputeZero');
    assert.strictEqual(run.outputCalls.length, 1);
    assert.ok(run.outputCalls[0].output.includes('NotRun: out-of-scope: Foo'));
    assert.strictEqual(run.outputCalls[0].item.label, 'ComputeZero');
  });

  test('a test the runner codeunit skipped is skipped', async () => {
    const run = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero',
      status: 'skipped', skipped: true, message: 'OnBeforeTestRun answered false',
    });
    assert.strictEqual(run.skippedCalls.length, 1);
    assert.ok(run.outputCalls[0].output.includes('OnBeforeTestRun answered false'));
  });

  test('a timed-out test is errored', async () => {
    const run = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero',
      status: 'error', notRun: true, clock: 'cpu', message: 'Test exceeded 20s timeout.',
    });
    assert.strictEqual(run.skippedCalls.length, 0);
    assert.strictEqual(run.erroredCalls.length, 1);
    assert.strictEqual(run.erroredCalls[0].message.message, 'Test exceeded 20s timeout.');
  });

  test('a flagged pass passes and says it is flagged', async () => {
    const run = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles',
      status: 'pass', flagged: true,
    });
    assert.strictEqual(run.passedCalls.length, 1);
    assert.strictEqual(run.outputCalls.length, 1);
    assert.ok(/flagged/i.test(run.outputCalls[0].output));
  });

  test('a test that ran against stubs lists them, whatever its outcome', async () => {
    const stub = 'Calc: procedure "Multiply"(Arg1: Integer, Arg2: Integer): Integer';
    for (const status of ['pass', 'fail'] as const) {
      const run = await runOne({
        type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles',
        status, stubbed: true, generatedStubs: [stub],
      });
      assert.strictEqual(run.outputCalls.length, 1, status);
      assert.strictEqual(run.outputCalls[0].output, `Ran against a stub, it does not exist yet:\r\n  ${stub}\r\n`);
      assert.strictEqual(run.outputCalls[0].item.label, 'ComputeDoubles');
    }
    const two = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles',
      status: 'fail', stubbed: true, generatedStubs: [stub, 'Calc: procedure "Divide"(): Integer'],
    });
    assert.strictEqual(two.outputCalls[0].output, `Ran against stubs, they do not exist yet:\r\n  ${stub}\r\n  Calc: procedure "Divide"(): Integer\r\n`);
  });

  test('TDD mode is asked for on every request while it is on, and never otherwise', async () => {
    let on = true;
    const engine = new StubEngine();
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    const controller = new AlchemistTestController(() => engine, model, {}, { tdd: () => on });
    await controller.refreshTestsFromModel(model);
    const run = () => triggerRun((controller as any).controller, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    await run();
    assert.strictEqual(engine.lastReq!.tdd, true);
    on = false;
    await run();
    assert.ok(!('tdd' in engine.lastReq!));
  });

  test('stop after the first failure and the test time limit are read at each run, and sent only off their defaults', async () => {
    let stop = true;
    let secs = 60;
    const engine = new StubEngine();
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    const controller = new AlchemistTestController(() => engine, model, {}, { stopAfterFirstFailure: () => stop, testTimeoutSecs: () => secs });
    await controller.refreshTestsFromModel(model);
    const run = () => triggerRun((controller as any).controller, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    await run();
    assert.strictEqual(engine.lastReq!.stopAfterFirstFailure, true);
    assert.strictEqual(engine.lastReq!.testTimeoutSecs, 60);
    stop = false;
    for (const off of [0, -1, NaN, '5' as any]) {
      secs = off;
      await run();
      assert.ok(!('stopAfterFirstFailure' in engine.lastReq!));
      assert.ok(!('testTimeoutSecs' in engine.lastReq!), String(off));
    }
  });

  test('an unflagged pass writes no output', async () => {
    const run = await runOne({ type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'x', status: 'pass' });
    assert.strictEqual(run.outputCalls.length, 0);
  });

  test('v3 stack frames are text: each becomes a frame with a label and no position', async () => {
    const frame = '"ProbeLib"(CodeUnit 50300).Boom line 2 - ProbeApp by ALchemist version 1.0.0.0';
    const run = await runOne({
      type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero',
      status: 'fail', message: 'boom 5', stackFrames: [frame],
    });
    const msg: any = run.failedCalls[0].message;
    assert.strictEqual(msg.stackTrace.length, 1);
    assert.strictEqual(msg.stackTrace[0].label, frame);
    assert.strictEqual(msg.stackTrace[0].uri, undefined);
    assert.strictEqual(msg.stackTrace[0].position, undefined);
    assert.strictEqual(msg.location, undefined, 'no frames, no location');
  });

  test('there is no replayed TestRun: the controller has no way to take a result from outside', async () => {
    const { controller } = await makeController(new StubEngine());
    assert.strictEqual((controller as any).updateFromResult, undefined);
  });

  test('a result is not replayed from result.tests', async () => {
    const summary = makeEmpty({
      tests: [{ name: 'ComputeDoubles', status: 'passed', durationMs: 8, message: undefined, stackTrace: undefined, alSourceLine: undefined, alSourceColumn: undefined }],
    });
    const engine = new StubEngine([[], []], [summary, summary]);
    const { mockController } = await makeController(engine);
    await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    assert.strictEqual(mockController.__lastTestRun.passedCalls.length, 0);
  });

  test('test item not found in map: streaming event silently dropped', async () => {
    const events: TestEvent[] = [
      { type: 'test', codeunit: 50100, method: 'NotInTree', name: 'Codeunit50100.NotInTree', status: 'pass', durationMs: 1 },
      { type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass', durationMs: 5 },
    ];
    const engine = new StubEngine([[], events], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    const run = mockController.__lastTestRun;

    // Only the recognised test name produced a passed call.
    assert.strictEqual(run.passedCalls.length, 1);
    assert.strictEqual(run.passedCalls[0].item.label, 'ComputeDoubles');
  });

  test('error status routes to run.errored with TestMessage', async () => {
    const events: TestEvent[] = [
      { type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero', status: 'error', durationMs: 4, message: 'compile error' },
    ];
    const engine = new StubEngine([[], events], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    const run = mockController.__lastTestRun;

    assert.strictEqual(run.erroredCalls.length, 1);
    assert.strictEqual(run.erroredCalls[0].duration, 4);
    assert.strictEqual((run.erroredCalls[0].message).message, 'compile error');
    assert.strictEqual(run.passedCalls.length, 0);
    assert.strictEqual(run.failedCalls.length, 0);
  });

  test('loadDetailedCoverage callback returns details from getDetails', async () => {
    const cov: ProtoFileCoverage[] = [
      {
        file: 'src/A.al',
        lines: [{ line: 5, hits: 2 }, { line: 6, hits: 0 }],
        totalStatements: 2,
        hitStatements: 1,
        statements: [
          { id: 0, scope: 'S', line: 5, column: 1, hits: 2 },
          { id: 1, scope: 'S', line: 6, column: 1, hits: 0 },
        ],
      },
    ];
    const engine = new StubEngine([[]], [makeEmpty({ coverageV2: cov })]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    const run = mockController.__lastTestRun;

    assert.ok(run.coverageCalls.length >= 1);
    const fc = run.coverageCalls[0];

    // Pull the loadDetailedCoverage callback off the run profile.
    const profile = mockController.__lastRunProfile;
    assert.ok(profile.loadDetailedCoverage, 'loadDetailedCoverage should be wired on the profile');

    const fakeRun: any = {};
    const fakeToken: any = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) };
    const details = await profile.loadDetailedCoverage(fakeRun, fc, fakeToken);
    assert.ok(Array.isArray(details));
    assert.strictEqual(details.length, 2);
    // Lines are 1-based on input → 0-based positions, now carried as Ranges.
    assert.strictEqual((details[0].location as vscode.Range).start.line, 4);
    assert.strictEqual((details[1].location as vscode.Range).start.line, 5);
    // The stub answers both apps of the fixture with this file: 2 hits each.
    assert.strictEqual(details[0].executed, 4);
    assert.strictEqual(details[1].executed, 0);
  });

  test('per-test coverage: a file names the tests that ran it, and each test loads only its own statements', async () => {
    const st = (id: number, line: number, hits: number) => ({ id, scope: 'S', line, column: 1, hits });
    const cov: ProtoFileCoverage[] = [{ file: 'src/A.al', lines: [], statements: [st(0, 5, 2), st(1, 6, 0), st(2, 7, 1)] }];
    const event: TestEvent = { type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass' };
    const perTestCoverage = [
      { test: 'Codeunit50100.ComputeDoubles', coverage: [{ file: 'src/A.al', lines: [], statements: [st(0, 5, 2)] }] },
      // A test the tree does not know: dropped.
      { test: 'Codeunit1.Gone', coverage: [{ file: 'src/A.al', lines: [], statements: [st(2, 7, 1)] }] },
    ];
    const engine = new StubEngine([[], [event]], [makeEmpty(), makeEmpty({ coverageV2: cov, perTestCoverage })]);
    const { mockController } = await makeController(engine);
    const token = new vscode.CancellationTokenSource().token;
    const run = await triggerRun(mockController, new vscode.TestRunRequest(), token);

    assert.strictEqual(engine.lastReq!.perTestCoverage, true, 'every run asks for it');
    const [fc] = run.coverageCalls;
    assert.deepStrictEqual(fc.includesTests.map((i: vscode.TestItem) => i.label), ['ComputeDoubles']);

    const load = mockController.__lastRunProfile.loadDetailedCoverageForTest;
    const details = await load(run, fc, fc.includesTests[0], token);
    assert.deepStrictEqual(details.map((d: any) => [d.location.start.line, d.executed]), [[4, 2]]);
    assert.deepStrictEqual(await load(run, fc, { id: 'other' }, token), [], 'a test that did not run the file');
    assert.strictEqual((await mockController.__lastRunProfile.loadDetailedCoverage(run, fc, token)).length, 3, 'the whole run still has every statement');
  });

  test('a run with no per-test coverage names no tests on its files', async () => {
    const cov: ProtoFileCoverage[] = [{ file: 'src/A.al', lines: [], statements: [{ id: 0, scope: 'S', line: 5, column: 1, hits: 2 }] }];
    const engine = new StubEngine([[]], [makeEmpty({ coverageV2: cov })]);
    const { mockController } = await makeController(engine);
    const run = await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    assert.strictEqual(run.coverageCalls[0].includesTests, undefined);
  });

  test('engine returns no coverageV2 → no addCoverage calls', async () => {
    const engine = new StubEngine([[]], [makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    const run = mockController.__lastTestRun;
    assert.strictEqual(run.coverageCalls.length, 0);
  });

  test('captureValues + iterationTracking + coverage flags forwarded on every request', async () => {
    const engine = new StubEngine([[]], [makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    const req = engine.lastReq!;
    assert.strictEqual(req.captureValues, true);
    assert.strictEqual(req.iterationTracking, true);
    assert.strictEqual(req.coverage, true);
    assert.ok(Array.isArray(req.sourcePaths) && req.sourcePaths.length > 0);
  });

  // AL.Runner 2.7.0 rejects any sourcePaths entry that is not an existing
  // directory ("bundle directory not found") — the exact shape of bug that
  // shipped in scratch mode. "Run All" over the multi-app fixture exercises
  // both branches of testController.ts's per-app derivation: MainApp has no
  // dependencies (falls back to `[app.path]`), MainApp.Test depends on
  // MainApp (`depPaths` has length > 0) — so both must independently hold
  // up against the real on-disk fixture directories.
  test('sourcePaths for every per-app run are absolute, existing directories — never a file', async () => {
    const engine = new StubEngine([[], []], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);

    const allSourcePaths: string[][] = [];
    const originalRunTests = engine.runTests.bind(engine);
    engine.runTests = async (req, onTest) => {
      allSourcePaths.push(req.sourcePaths.slice());
      return originalRunTests(req, onTest);
    };

    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);

    assert.strictEqual(allSourcePaths.length, 2, 'expected both fixture apps to run');
    for (const paths of allSourcePaths) {
      assert.ok(paths.length > 0);
      for (const p of paths) {
        assert.ok(path.isAbsolute(p), `expected an absolute path, got ${p}`);
        assert.ok(!p.endsWith('.al'), `sourcePaths entry must be a directory, not a file: ${p}`);
        assert.ok(fs.statSync(p).isDirectory(), `expected an existing directory, got ${p}`);
      }
    }
  });

  // C1: cancellation mid-loop. The first app's runTests fires the cancel,
  // and we then assert that the second app is *not* invoked. The cleanest
  // way to drive this is to override engine.runTests on the first call so
  // it triggers cancel before resolving. Capture the requests array to
  // verify only one runTests call happened.
  test('cancel mid-loop skips remaining apps (C1)', async () => {
    const engine = new StubEngine([[], []], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();

    const calls: Array<{ sourcePaths: string[] }> = [];
    const originalRunTests = engine.runTests.bind(engine);
    engine.runTests = async (req, onTest) => {
      calls.push({ sourcePaths: req.sourcePaths.slice() });
      // Fire cancel during the first app's runTests. The second app's
      // iteration must observe token.isCancellationRequested at the top
      // and break before invoking engine.runTests.
      if (calls.length === 1) {
        tokenSrc.cancel();
      }
      return originalRunTests(req, onTest);
    };

    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);

    assert.strictEqual(calls.length, 1, 'second app should NOT have been invoked after cancel');
    assert.strictEqual(engine.canceled, true, 'engine.cancel() must have been forwarded');
  });

  /** Runs every app with an engine that cancels the run during the first app and then returns `result`. */
  async function resultsOfCancelledRun(result: ExecutionResult): Promise<ExecutionResult[]> {
    const engine = new StubEngine();
    const handed: ExecutionResult[] = [];
    const { mockController } = await makeController(engine, { onResult: r => { handed.push(r); } });
    const tokenSrc = new vscode.CancellationTokenSource();
    engine.runTests = async () => { tokenSrc.cancel(); return result; };
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    return handed;
  }

  test('a stopped run whose request died is not handed on as a failed run', async () => {
    const died = makeEmpty({ summary: undefined, exitCode: 1, stderrOutput: ['ServerProcess disposed mid-request'] });
    assert.deepStrictEqual(await resultsOfCancelledRun(died), []);
  });

  test('a stopped run that still ended with a summary is handed on', async () => {
    const ended = makeEmpty({ cancelled: true });
    assert.deepStrictEqual(await resultsOfCancelledRun(ended), [ended]);
  });

  test('a run that failed without being stopped is handed on', async () => {
    const failed = makeEmpty({ summary: undefined, exitCode: 1, stderrOutput: ['error AL0118'] });
    const engine = new StubEngine([[]], [failed]);
    const handed: ExecutionResult[] = [];
    const { mockController } = await makeController(engine, { onResult: r => { handed.push(r); } });
    await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    assert.ok(handed.length > 0);
    assert.ok(handed.every(r => r.summary === undefined && r.exitCode === 1));
  });

  // C1: items that didn't get a streaming event during a cancelled run
  // should be reported as `skipped` (spec §471). Without the cleanup
  // path they'd stay stuck in the running spinner.
  test('cancelled run marks unreported test items as skipped (C1)', async () => {
    // The test-owning app (MainApp.Test) is the second iteration; the
    // first iteration (MainApp) has no test items. Events fire during
    // iteration 2 — that's when currentAppId scopes to MainApp.Test
    // and resolveTestItemByName can find ComputeDoubles. Cancel fires
    // after iteration 2 runs, leaving ComputeZero unreported so the
    // cancel-cleanup path marks it as skipped.
    const events: TestEvent[] = [
      { type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass', durationMs: 4 },
    ];
    const engine = new StubEngine([[], events], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);
    const tokenSrc = new vscode.CancellationTokenSource();

    const originalRunTests = engine.runTests.bind(engine);
    engine.runTests = async (req, onTest) => {
      // Drive the events first, *then* cancel. That mirrors the realistic
      // sequence: some events arrive, user clicks cancel, summary lands.
      const result = await originalRunTests(req, onTest);
      // Cancel after the test-owning iteration completes (callCount===2)
      // so the cleanup path observes the cancellation and reports the
      // remaining unreported items as skipped.
      if (engine.callCount === 2) {
        tokenSrc.cancel();
      }
      return result;
    };

    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
    const run = mockController.__lastTestRun;

    // ComputeDoubles got a passed event → not in skipped.
    assert.strictEqual(run.passedCalls.length, 1);
    assert.strictEqual(run.passedCalls[0].item.label, 'ComputeDoubles');

    // The OTHER test items must be present in skippedCalls.
    const skippedLabels = run.skippedCalls.map((s: any) => s.item.label);
    assert.ok(skippedLabels.includes('ComputeZero'),
      `ComputeZero should be skipped after cancel; got: ${skippedLabels.join(', ')}`);

    // None of the skipped items duplicate a reported one.
    const reported = new Set([
      ...run.passedCalls.map((c: any) => c.item.id),
      ...run.failedCalls.map((c: any) => c.item.id),
      ...run.erroredCalls.map((c: any) => c.item.id),
    ]);
    for (const sk of run.skippedCalls) {
      assert.ok(!reported.has(sk.item.id),
        `item ${sk.item.label} should not appear in both reported and skipped sets`);
    }

    // run.end() must still be called.
    assert.strictEqual(run.ended, true);
  });

  // M5: VS Code <1.93 doesn't expose TestMessageStackFrame. Monkey-patch
  // it off the mock and verify the controller degrades gracefully —
  // location is still set, stackTrace is left undefined.
  test('older VS Code without TestMessageStackFrame: location still set, stackTrace absent (M5)', async () => {
    const vscodeMock: any = require('vscode');
    const saved = vscodeMock.TestMessageStackFrame;
    delete vscodeMock.TestMessageStackFrame;
    try {
      const events: TestEvent[] = [
        {
          type: 'test',
          codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero',
          status: 'fail',
          message: 'boom',
          frames: [{ name: 'Helpers.Compute', file: '/abs/Test.al', line: 17, column: 9 }],
        },
      ];
      const engine = new StubEngine([[], events], [makeEmpty(), makeEmpty()]);
      const { mockController } = await makeController(engine);
      const tokenSrc = new vscode.CancellationTokenSource();
      await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);
      const run = mockController.__lastTestRun;

      assert.strictEqual(run.failedCalls.length, 1);
      const msg: any = run.failedCalls[0].message;
      assert.strictEqual(msg.stackTrace, undefined,
        'stackTrace must NOT be set when TestMessageStackFrame is unavailable');
      assert.ok(msg.location, 'location should still be derived from the frames');
      assert.strictEqual(msg.location.uri.fsPath, '/abs/Test.al');
      assert.strictEqual(msg.location.range.start.line, 16);
      assert.strictEqual(msg.location.range.start.character, 8);
    } finally {
      vscodeMock.TestMessageStackFrame = saved;
    }
  });

  // M6: two sequential runs on the same controller must each produce
  // their own __lastTestRun and reset reportedItemIds between runs.
  test('two sequential runs on same controller resolve correctly (M6)', async () => {
    const events1: TestEvent[] = [
      { type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass', durationMs: 1 },
    ];
    const events2: TestEvent[] = [
      { type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero', status: 'fail', durationMs: 2, message: 'second-run failure' },
    ];
    // 4 invocations total (2 apps × 2 runs); the StubEngine clamps so
    // we provide enough batches and summaries. Each pair of slots maps
    // to one run: slot 0=MainApp, slot 1=MainApp.Test (test-owning).
    // Events fire only during the test-owning iteration so
    // resolveTestItemByName can match via currentAppId.
    const engine = new StubEngine(
      [[], events1, [], events2],
      [makeEmpty(), makeEmpty(), makeEmpty(), makeEmpty()],
    );
    const { mockController } = await makeController(engine);

    // Run 1.
    const tokenSrc1 = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc1.token);
    const run1 = mockController.__lastTestRun;
    assert.strictEqual(run1.passedCalls.length, 1, 'run 1: one passed');
    assert.strictEqual(run1.failedCalls.length, 0, 'run 1: no failed');
    assert.strictEqual(run1.ended, true);

    // Run 2: the prior run's reportedItemIds must NOT leak. Cancelling
    // the second run after both events would otherwise mark items
    // covered by run 1 as already-reported and miss them in skipped.
    const tokenSrc2 = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc2.token);
    const run2 = mockController.__lastTestRun;

    // __lastTestRun must be the second run, not run1.
    assert.notStrictEqual(run2, run1, '__lastTestRun must be overwritten between runs');

    assert.strictEqual(run2.passedCalls.length, 0, 'run 2: no passed');
    assert.strictEqual(run2.failedCalls.length, 1, 'run 2: one failed');
    assert.strictEqual((run2.failedCalls[0].message).message, 'second-run failure');
    assert.strictEqual(run2.ended, true);

    // Sanity: original run1 spy state untouched.
    assert.strictEqual(run1.passedCalls.length, 1);
  });

  test('a run with no decoration sink still reports its tests', async () => {
    const engine = new StubEngine(
      [
        [],
        [
          {
            type: 'test',
            codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles',
            status: 'pass',
            durationMs: 12,
            capturedValues: [
              {
                scopeName: 'local',
                objectName: 'Test.al',
                variableName: 'x',
                value: '99',
                statementId: 0,
              },
            ],
          },
        ],
      ],
      [makeEmpty(), makeEmpty()],
    );
    const { controller, mockController } = await makeController(engine);

    // Deliberately do NOT call setDecorationManager; the controller's
    // decorationManager field stays undefined.
    assert.strictEqual((controller as any).decorationManager, undefined);

    const tokenSrc = new vscode.CancellationTokenSource();
    // Should not crash even though the manager is undefined.
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);

    const run = mockController.__lastTestRun;
    // Test should still pass normally.
    assert.strictEqual(run.passedCalls.length, 1);
    assert.strictEqual(run.passedCalls[0].item.label, 'ComputeDoubles');
  });

});

suite('TestController: value buckets', () => {
  const TEST_APP = '22222222-2222-2222-2222-222222222222';
  const TEST_APP_PATH = path.join(FIX, 'multi-app', 'MainApp.Test');
  const TEST_FILE = path.join(TEST_APP_PATH, 'src', 'SomeTest.Codeunit.al');
  const LIB_FILE = path.join(FIX, 'multi-app', 'MainApp', 'src', 'SomeCodeunit.Codeunit.al');
  const coverage: ProtoFileCoverage[] = [
    { file: LIB_FILE.replace(/\\/g, '/'), statements: [{ id: 7, scope: 'Compute', line: 9, column: 9, hits: 2 }] },
  ];
  const loop = { id: 0, scope: 'Compute', file: LIB_FILE, line: 8, endLine: 10, iterationCount: 1, iterations: [{ index: 1, statements: [7], lines: [9] }] };
  const doubles: TestEvent = {
    type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass', durationMs: 1,
    capturedValues: [{ scopeName: 'Compute', alSourceFile: LIB_FILE.replace(/\\/g, '/'), variableName: 'n', value: 6, statementId: 7, loop: 0, iteration: 1 }],
    loops: [loop],
  };
  const zero: TestEvent = {
    type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero', status: 'fail', durationMs: 2, message: 'expected 0',
  };

  /** Runs every app; the test app streams `events`. Returns the buckets the sink was handed, and every other call on it. */
  async function bucketsOf(events: TestEvent[], summary: ExecutionResult = makeEmpty({ coverageV2: coverage })) {
    const buckets: TestBucket[] = [];
    const otherCalls: string[] = [];
    const sink: any = new Proxy({ setTestValues: (b: TestBucket) => { buckets.push(b); } }, {
      get: (target: any, prop: string) => target[prop] ?? (() => { otherCalls.push(prop); }),
    });
    const engine = new StubEngine([[], events], [makeEmpty(), summary]);
    const made = await makeController(engine);
    made.controller.setDecorationManager(sink);
    await triggerRun(made.mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    return { buckets, otherCalls, ...made };
  }

  test('every test line of the app result becomes a bucket keyed by its item id', async () => {
    const { buckets, controller } = await bucketsOf([doubles, zero]);
    assert.deepStrictEqual(buckets.map(b => b.id), [
      testItemId(TEST_APP, 50100, 'ComputeDoubles'),
      testItemId(TEST_APP, 50100, 'ComputeZero'),
    ]);
    assert.deepStrictEqual(buckets.map(b => b.label), ['ComputeDoubles', 'ComputeZero']);
    for (const b of buckets) { assert.ok(controller.getTestItemsById().has(b.id), b.id); }
  });

  test('a bucket carries captures with absolute files, loops, the app folder and the model of its result', async () => {
    const { buckets } = await bucketsOf([doubles, zero]);
    const [b] = buckets;
    assert.strictEqual(b.appPath, TEST_APP_PATH);
    assert.deepStrictEqual(b.captures, [
      { scopeName: 'Compute', sourceFile: path.resolve(LIB_FILE), variableName: 'n', value: '6', statementId: 7 },
    ]);
    assert.strictEqual(b.loops.length, 1);
    assert.strictEqual(b.loops[0].loopId, '0', 'no id prefix: a bucket holds one test');
    assert.strictEqual(b.loops[0].steps[0].capturedValues[0].value, '6');
    assert.strictEqual(b.model.forFile(LIB_FILE)!.lookup('Compute', 7)!.line, 9);
    assert.strictEqual(buckets[1].model, b.model, 'the tests of one result share its statement index');
    assert.deepStrictEqual(buckets[1].captures, []);
    assert.deepStrictEqual(buckets[1].loops, []);
  });

  test('a bucket carries the record events of its test, as the runner sent them, under the test label', async () => {
    const recordEvents: TestEvent['recordEvents'] = [{
      kind: 'load', operation: 'load', seq: 0, found: true, temporary: false, table: { id: 50100, name: 'Item' },
      key: [{ id: 1, name: 'No.', value: 1 }], file: 'C:/ws/Lib.al', line: 9,
    }];
    const { buckets } = await bucketsOf([{ ...doubles, recordEvents, recordLoadsTruncated: true }, zero]);
    const [records, none] = buckets.map(b => b.records!);
    assert.strictEqual(records.name, 'ComputeDoubles');
    assert.strictEqual(records.recordEvents, recordEvents);
    assert.strictEqual(records.recordLoadsTruncated, true);
    assert.strictEqual(records.capturedValues, doubles.capturedValues);
    assert.strictEqual(none.recordEvents, undefined, 'a test line without events');
  });

  test('the Message() calls of a test go to its bucket, its loop steps and its Test Explorer output', async () => {
    const messages = [
      { text: 'in loop', scopeName: 'Compute', statementId: 7, loop: 0, iteration: 1 },
      { text: 'after', scopeName: 'Compute', statementId: 7 },
    ];
    const { buckets, mockController } = await bucketsOf([{ ...doubles, messages }, zero]);
    assert.deepStrictEqual(buckets[0].messages, messages);
    assert.deepStrictEqual(buckets[0].loops[0].steps[0].messages, ['in loop']);
    assert.deepStrictEqual(buckets[1].messages, []);
    const output = mockController.__lastTestRun.outputCalls.filter((c: any) => c.item?.label === 'ComputeDoubles').map((c: any) => c.output);
    assert.deepStrictEqual(output, ['Message: in loop\r\n', 'Message: after\r\n']);
  });

  test('a capture file relative to the app folder is stored absolute', async () => {
    const ev: TestEvent = { ...doubles, loops: undefined, capturedValues: [{ scopeName: 'S', alSourceFile: 'src/SomeTest.Codeunit.al', variableName: 'x', value: 'v', statementId: 1 }] };
    const { buckets } = await bucketsOf([ev]);
    assert.strictEqual(buckets[0].captures[0].sourceFile, TEST_FILE);
  });

  test('a capture with no file keeps none', async () => {
    const ev: TestEvent = { ...doubles, loops: undefined, capturedValues: [{ scopeName: 'S', variableName: 'x', value: 'v', statementId: 1 }] };
    const { buckets } = await bucketsOf([ev]);
    assert.strictEqual(buckets[0].captures[0].sourceFile, '');
  });

  test('the declaration is the test file and its procedure line', async () => {
    const { buckets } = await bucketsOf([doubles, zero]);
    assert.deepStrictEqual(buckets[0].declaration, { file: TEST_FILE, procedureLine: 9 });
    // ComputeZero has an attribute between [Test] and the procedure.
    assert.deepStrictEqual(buckets[1].declaration, { file: TEST_FILE, procedureLine: 21 });
  });

  test('failed and message come from the test line', async () => {
    const { buckets } = await bucketsOf([doubles, zero]);
    assert.deepStrictEqual(buckets.map(b => [b.failed, b.message]), [[false, undefined], [true, 'expected 0']]);
  });

  test('a test that was not run is not a failure', async () => {
    const { buckets } = await bucketsOf([{ ...zero, status: 'error', notRun: true, message: 'NotRun: x' }]);
    assert.strictEqual(buckets[0].failed, false);
  });

  test('a test a stopped run did not run keeps the bucket it had', async () => {
    const stopped: TestEvent = { ...zero, status: 'error', notRun: true, message: 'NotRun: out-of-scope: cancelled' };
    const { buckets } = await bucketsOf([doubles, stopped], makeEmpty({ coverageV2: coverage, cancelled: true }));
    assert.deepStrictEqual(buckets.map(b => b.label), ['ComputeDoubles']);
  });

  test('a test that errored is a failure', async () => {
    const { buckets } = await bucketsOf([{ ...zero, status: 'error' }]);
    assert.strictEqual(buckets[0].failed, true);
  });

  test('the failure position is the innermost frame with a file and a line', async () => {
    const { buckets } = await bucketsOf([{ ...zero, frames: [
      { name: 'Sys.X' },
      { name: 'Lib.Compute', file: LIB_FILE.replace(/\\/g, '/'), line: 9, column: 13 },
      { name: 'SomeTest.ComputeZero', file: TEST_FILE.replace(/\\/g, '/'), line: 26, column: 9 },
    ] }]);
    assert.deepStrictEqual(buckets[0].failure, { file: path.resolve(LIB_FILE), line: 9, column: 13 });
  });

  test('a relative frame file is resolved against the app folder', async () => {
    const { buckets } = await bucketsOf([{ ...zero, frames: [{ name: 'T.Z', file: 'src/SomeTest.Codeunit.al', line: 26, column: 9 }] }]);
    assert.deepStrictEqual(buckets[0].failure, { file: TEST_FILE, line: 26, column: 9 });
  });

  test('no frames, or none with a file and a line, is no failure position', async () => {
    const { buckets } = await bucketsOf([
      { ...zero, stackFrames: ['"T"(CodeUnit 1).Z line 2'] },
      { ...zero, method: 'ComputeDoubles', frames: [{ name: 'T.Z', line: 26 }] },
    ]);
    assert.deepStrictEqual(buckets.map(b => b.failure), [undefined, undefined]);
  });

  test('a test line with no item in the tree gets no bucket', async () => {
    const { buckets } = await bucketsOf([{ ...doubles, method: 'NotInTree' }, zero]);
    assert.deepStrictEqual(buckets.map(b => b.label), ['ComputeZero']);
  });

  test('streaming sets no active test: the sink is only handed buckets', async () => {
    const { otherCalls } = await bucketsOf([doubles, zero]);
    assert.deepStrictEqual(otherCalls, []);
  });

  test('buckets are handed over when the app result lands, not per test line', async () => {
    const buckets: TestBucket[] = [];
    const engine = new StubEngine([[], [doubles]], [makeEmpty(), makeEmpty({ coverageV2: coverage })]);
    const { controller, mockController } = await makeController(engine);
    controller.setDecorationManager({ setTestValues: b => { buckets.push(b); } });
    const original = engine.runTests.bind(engine);
    const seenWhileStreaming: number[] = [];
    engine.runTests = async (req, onTest) => original(req, e => { onTest?.(e); seenWhileStreaming.push(buckets.length); });
    await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    assert.deepStrictEqual(seenWhileStreaming, [0]);
    assert.strictEqual(buckets.length, 1);
  });

  test('a run where nothing was affected hands over no bucket', async () => {
    const nothing = makeEmpty({ coverageV2: coverage, summary: { passed: 0, failed: 0, errors: 0, total: 0, affected: { ran: 0, skipped: 2, skippedFailing: 0 } } });
    const { buckets } = await bucketsOf([], nothing);
    assert.deepStrictEqual(buckets, []);
  });

  test('a bucket carries the test\'s own hits when the runner sent them, and none otherwise', async () => {
    const own = [{ file: coverage[0].file, statements: [{ id: 7, scope: 'Compute', line: 9, column: 9, hits: 1 }] }];
    const perTestCoverage = [{ test: 'Codeunit50100.ComputeDoubles', coverage: own }];
    const { buckets } = await bucketsOf([doubles, zero], makeEmpty({ coverageV2: coverage, perTestCoverage }));
    assert.deepStrictEqual(buckets.map(b => b.hits?.forFile(LIB_FILE)?.lineRollup().get(9)), [1, undefined]);
    assert.strictEqual(buckets[0].model.forFile(LIB_FILE)?.lineRollup().get(9), 2, 'the model stays the whole run');
    assert.ok(buckets[1].hits, 'a test the runner sent no statements for ran none, when the run has per-test coverage');

    const { buckets: without } = await bucketsOf([doubles]);
    assert.strictEqual(without[0].hits, undefined);
  });

  test('a result with no coverage table still hands over its buckets', async () => {
    const { buckets } = await bucketsOf([zero], makeEmpty());
    assert.strictEqual(buckets.length, 1);
    assert.strictEqual(buckets[0].model.hasStatements, false);
  });

  test('the bucket and the listener carry the app that ran, whatever editor is active', async () => {
    const buckets: TestBucket[] = [];
    const apps: Array<string | undefined> = [];
    const engine = new StubEngine([[], [doubles]], [makeEmpty(), makeEmpty({ coverageV2: coverage })]);
    const { controller, mockController } = await makeController(engine, { onResult: (_r, app) => apps.push(app?.name) });
    controller.setDecorationManager({ setTestValues: b => { buckets.push(b); } });
    const original = vscode.window.activeTextEditor;
    // The active editor shows a file of the other app.
    (vscode.window as any).activeTextEditor = { document: { uri: vscode.Uri.file(LIB_FILE), fileName: LIB_FILE, languageId: 'al' } };
    try {
      await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    } finally {
      (vscode.window as any).activeTextEditor = original;
    }
    assert.deepStrictEqual(apps, ['MainApp', 'MainApp.Test']);
    assert.strictEqual(buckets[0].id, testItemId(TEST_APP, 50100, 'ComputeDoubles'));
    assert.strictEqual(buckets[0].appPath, TEST_APP_PATH);
  });

  test('without a workspace model a test line resolves by codeunit and method, against the workspace folder', async () => {
    const buckets: TestBucket[] = [];
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    const engine = new StubEngine([[doubles]], [makeEmpty({ coverageV2: coverage })]);
    const controller = new AlchemistTestController(() => engine);
    await controller.refreshTestsFromModel(model);
    controller.setDecorationManager({ setTestValues: b => { buckets.push(b); } });
    (vscode as any).workspace.workspaceFolders = [{ uri: vscode.Uri.file(TEST_APP_PATH) }];
    try {
      await triggerRun((controller as any).controller, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    } finally {
      (vscode as any).workspace.workspaceFolders = [];
    }
    assert.deepStrictEqual(buckets.map(b => [b.id, b.appPath]), [[testItemId(TEST_APP, 50100, 'ComputeDoubles'), TEST_APP_PATH]]);
  });
});

// The legacy single-folder fallback (no WorkspaceModel passed to the
// constructor) predates multi-app support but is still reachable — it's
// exercised whenever the controller is constructed without a model. Same
// AL.Runner 2.7.0 contract applies: the workspace folder passed as
// sourcePaths must be an absolute, existing directory.
suite('AlchemistTestController — legacy single-folder sourcePaths (no WorkspaceModel)', () => {
  test('falls back to the workspace folder as an absolute, existing directory', async () => {
    const engine = new StubEngine([[]], [makeEmpty()]);
    const controller = new AlchemistTestController(() => engine);
    const mockController = (controller as any).controller;

    const wsFolder = path.join(FIX, 'multi-app', 'MainApp');
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: wsFolder }, name: 'ws', index: 0 }];

    try {
      const tokenSrc = new vscode.CancellationTokenSource();
      await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);

      const req = engine.lastReq!;
      assert.deepStrictEqual(req.sourcePaths, [wsFolder]);
      assert.ok(path.isAbsolute(req.sourcePaths[0]), `expected an absolute path, got ${req.sourcePaths[0]}`);
      assert.ok(!req.sourcePaths[0].endsWith('.al'), 'sourcePaths entry must be a directory, not a file');
      assert.ok(fs.statSync(req.sourcePaths[0]).isDirectory(), `expected an existing directory, got ${req.sourcePaths[0]}`);
    } finally {
      (vscode as any).workspace.workspaceFolders = [];
    }
  });

  test('the fallback request asks for per-test coverage, and for tdd when it is on', async () => {
    const wsFolder = path.join(FIX, 'multi-app', 'MainApp');
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: wsFolder }, name: 'ws', index: 0 }];
    try {
      for (const on of [true, false]) {
        const engine = new StubEngine([[]], [makeEmpty()]);
        const controller = new AlchemistTestController(() => engine, undefined, {}, { tdd: () => on });
        await triggerRun((controller as any).controller, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
        assert.strictEqual(engine.lastReq!.perTestCoverage, true);
        if (on) { assert.strictEqual(engine.lastReq!.tdd, true); } else { assert.ok(!('tdd' in engine.lastReq!)); }
      }
    } finally {
      (vscode as any).workspace.workspaceFolders = [];
    }
  });

  test('no workspace folder available → runTests returns without calling the engine', async () => {
    const engine = new StubEngine([[]], [makeEmpty()]);
    const controller = new AlchemistTestController(() => engine);
    const mockController = (controller as any).controller;

    (vscode as any).workspace.workspaceFolders = [];
    const tokenSrc = new vscode.CancellationTokenSource();
    await triggerRun(mockController, new vscode.TestRunRequest(), tokenSrc.token);

    assert.strictEqual(engine.callCount, 0, 'engine.runTests must not be invoked with no workspace folder to fall back to');
  });
});

suite('AlchemistTestController — selection and affected runs', () => {
  const token = () => new vscode.CancellationTokenSource().token;

  test('one selected test: its siblings are excluded by exact name and only it runs', async () => {
    const engine = new StubEngine();
    const { mockController } = await makeController(engine);
    await triggerRun(mockController, new vscode.TestRunRequest([findTestItem(mockController, 'ComputeDoubles')!]), token());
    assert.strictEqual(engine.callCount, 1);
    assert.deepStrictEqual(engine.lastReq!.excludeTestsExact, ['Codeunit50100.ComputeZero']);
    assert.strictEqual(engine.lastReq!.runSelectedOnly, true);
  });

  test('one selected test is also handed over by exact name (AL Runner #10248)', async () => {
    const engine = new StubEngine();
    const { mockController } = await makeController(engine);
    await triggerRun(mockController, new vscode.TestRunRequest([findTestItem(mockController, 'ComputeDoubles')!]), token());
    assert.deepStrictEqual(engine.lastReq!.testsExact, ['Codeunit50100.ComputeDoubles']);
  });

  test('every test of the app selected: no filter is sent', async () => {
    const engine = new StubEngine();
    const { mockController } = await makeController(engine);
    const both = ['ComputeDoubles', 'ComputeZero'].map(n => findTestItem(mockController, n)!);
    await triggerRun(mockController, new vscode.TestRunRequest(both), token());
    assert.ok(!('excludeTestsExact' in engine.lastReq!));
    assert.ok(!('testsExact' in engine.lastReq!));
    assert.ok(!('runSelectedOnly' in engine.lastReq!));
  });

  test('a selected codeunit or app item means all its tests', async () => {
    for (const pick of ['codeunit', 'app'] as const) {
      const engine = new StubEngine();
      const { mockController } = await makeController(engine);
      const testItem = findTestItem(mockController, 'ComputeDoubles')!;
      let item: vscode.TestItem | undefined;
      mockController.items.forEach((appItem: vscode.TestItem) => {
        appItem.children.forEach((cu: vscode.TestItem) => {
          if (testItem.id.startsWith(cu.id.replace('codeunit-', 'test-'))) { item = pick === 'app' ? appItem : cu; }
        });
      });
      await triggerRun(mockController, new vscode.TestRunRequest([item!]), token());
      assert.strictEqual(engine.callCount, 1, pick);
      assert.ok(!('excludeTestsExact' in engine.lastReq!), pick);
      assert.ok(!('testsExact' in engine.lastReq!), pick);
    }
  });

  test('request.exclude removes tests from a Run All', async () => {
    const engine = new StubEngine();
    const { mockController } = await makeController(engine);
    const request = new vscode.TestRunRequest(undefined, [findTestItem(mockController, 'ComputeZero')!]);
    await triggerRun(mockController, request, token());
    assert.deepStrictEqual(engine.lastReq!.excludeTestsExact, ['Codeunit50100.ComputeZero']);
    assert.strictEqual(engine.lastReq!.runSelectedOnly, true);
  });

  test('an app whose selected tests are all excluded is not run', async () => {
    const engine = new StubEngine();
    const { mockController } = await makeController(engine);
    const item = findTestItem(mockController, 'ComputeZero')!;
    await triggerRun(mockController, new vscode.TestRunRequest([item], [item]), token());
    assert.strictEqual(engine.callCount, 0);
  });

  test('an affected run sends affectedOnly and no selection', async () => {
    const engine = new StubEngine();
    const { controller, mockController } = await makeController(engine);
    const request = new vscode.TestRunRequest([findTestItem(mockController, 'ComputeDoubles')!]);
    await controller.runTestsForRequest(request, { affectedOnly: true });
    assert.strictEqual(engine.lastReq!.affectedOnly, true);
    assert.ok(!('excludeTestsExact' in engine.lastReq!), 'the runner refuses a selection with affectedOnly');
    assert.ok(!('testsExact' in engine.lastReq!));
    assert.ok(!('runSelectedOnly' in engine.lastReq!));
  });

  test('an affected run where nothing ran adds no coverage', async () => {
    const coverageV2: ProtoFileCoverage[] = [{ file: path.join(FIX, 'multi-app', 'MainApp', 'src', 'SomeCodeunit.Codeunit.al'), statements: [] }];
    const nothing = makeEmpty({ coverageV2, summary: { passed: 0, failed: 0, errors: 0, total: 0, affected: { ran: 0, skipped: 2, skippedFailing: 0 } } });
    const engine = new StubEngine([[]], [nothing]);
    const { controller, mockController } = await makeController(engine);
    await controller.runTestsForRequest(new vscode.TestRunRequest(), { affectedOnly: true });
    assert.strictEqual(mockController.__lastTestRun.coverageCalls.length, 0);
  });

  test('a run waits for an engine that is still being located', async () => {
    const engine = new StubEngine();
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    let ready!: (e: ExecutionEngine) => void;
    const controller = new AlchemistTestController(() => new Promise<ExecutionEngine>(r => { ready = r; }), model);
    await controller.refreshTestsFromModel(model);
    const mockController = (controller as any).controller;

    const running = mockController.__lastRunProfile.runHandler(new vscode.TestRunRequest(), token());
    await new Promise(r => setImmediate(r));
    assert.strictEqual(engine.callCount, 0, 'nothing runs before the engine is there');
    assert.strictEqual(mockController.__lastTestRun, undefined, 'no TestRun before the engine is there');

    ready(engine);
    await running;
    assert.ok(engine.callCount > 0, 'the run starts once the engine resolves');
    assert.strictEqual(mockController.__lastTestRun.ended, true);
  });

  for (const [label, getEngine] of [
    ['a promise of undefined', async () => undefined],
    ['undefined', () => undefined],
  ] as const) {
    test(`with no runner (${label}) a run is silent and creates no TestRun`, async () => {
      const errors: string[] = [];
      const original = vscode.window.showErrorMessage;
      (vscode.window as any).showErrorMessage = (m: string) => { errors.push(m); };
      try {
        const controller = new AlchemistTestController(getEngine);
        const mockController = (controller as any).controller;
        await mockController.__lastRunProfile.runHandler(new vscode.TestRunRequest(), token());
        assert.deepStrictEqual(errors, []);
        assert.strictEqual(mockController.__lastTestRun, undefined);
      } finally {
        (vscode.window as any).showErrorMessage = original;
      }
    });
  }

  test('a run the runner reports as cancelled stops the loop over apps', async () => {
    const engine = new StubEngine([[]], [makeEmpty({ cancelled: true })]);
    const { mockController } = await makeController(engine);
    await triggerRun(mockController, new vscode.TestRunRequest(), token());
    assert.strictEqual(engine.callCount, 1, 'the second app must not start after a cancelled run');
  });
});

/** A StubEngine that counts cancels and runs `during` inside each engine request. */
class CountingEngine extends StubEngine {
  public cancels = 0;
  public during: (call: number) => void = () => {};
  async runTests(req: RunTestsRequest, onTest?: (event: TestEvent) => void): Promise<ExecutionResult> {
    const result = await super.runTests(req, onTest);
    this.during(this.callCount);
    return result;
  }
  async cancel(): Promise<void> { this.cancels++; }
}

suite('AlchemistTestController: the run token, one run at a time, run lifecycle', () => {
  const doubles: TestEvent = { type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass' };
  /** Cancels the token of the TestRun, as the stop button of Test Results does. */
  const pressStop = (mockController: any) => mockController.__lastTestRun.cancel();

  test('the Test Results stop button (run.token) cancels the engine once, skips unreported items and ends the run', async () => {
    const engine = new CountingEngine([[], [doubles]], [makeEmpty(), makeEmpty()]);
    const { mockController } = await makeController(engine);
    engine.during = call => { if (call === 2) { pressStop(mockController); } };

    const run = await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);

    assert.strictEqual(engine.cancels, 1);
    assert.deepStrictEqual(run.passedCalls.map((c: any) => c.item.label), ['ComputeDoubles']);
    assert.deepStrictEqual(run.skippedCalls.map((c: any) => c.item.label), ['ComputeZero']);
    assert.strictEqual(run.ended, true);
  });

  test('the stop button stops a save run too', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const ends: boolean[] = [];
    const { controller, mockController } = await makeController(engine, { onRunEnd: c => ends.push(c) });
    engine.during = call => { if (call === 1) { pressStop(mockController); } };

    await controller.runTestsForRequest(new vscode.TestRunRequest(), { affectedOnly: true });

    assert.strictEqual(engine.cancels, 1);
    assert.strictEqual(engine.callCount, 1, 'no second app after the stop');
    assert.deepStrictEqual(ends, [true]);
    assert.strictEqual(mockController.__lastTestRun.ended, true);
  });

  test('cancelling the passed token and run.token still cancels the engine once', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const { mockController } = await makeController(engine);
    const cts = new vscode.CancellationTokenSource();
    engine.during = call => { if (call === 1) { cts.cancel(); pressStop(mockController); } };

    await triggerRun(mockController, new vscode.TestRunRequest(), cts.token);

    assert.strictEqual(engine.cancels, 1);
  });

  test('the passed token alone still cancels', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const { mockController } = await makeController(engine);
    const cts = new vscode.CancellationTokenSource();
    engine.during = call => { if (call === 1) { cts.cancel(); } };

    const run = await triggerRun(mockController, new vscode.TestRunRequest(), cts.token);

    assert.strictEqual(engine.cancels, 1);
    assert.strictEqual(engine.callCount, 1);
    assert.ok(run.skippedCalls.length > 0, 'unreported items are skipped');
  });

  test('cancelling either token after the run ended does nothing', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const { mockController } = await makeController(engine);
    const cts = new vscode.CancellationTokenSource();

    const run = await triggerRun(mockController, new vscode.TestRunRequest(), cts.token);
    cts.cancel();
    pressStop(mockController);

    assert.strictEqual(engine.cancels, 0);
    assert.strictEqual(run.skippedCalls.length, 0);
  });

  test('a cancel between two apps of a run starts no second app', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const ends: boolean[] = [];
    const made = await makeController(engine, {
      onResult: () => pressStop(made.mockController),
      onRunEnd: c => ends.push(c),
    });

    await triggerRun(made.mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);

    assert.strictEqual(engine.callCount, 1);
    assert.deepStrictEqual(ends, [true]);
  });

  test('a token that was cancelled before the run began starts no app and skips every test', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const { mockController } = await makeController(engine);
    const cts = new vscode.CancellationTokenSource();
    cts.cancel();

    const run = await triggerRun(mockController, new vscode.TestRunRequest(), cts.token);

    assert.strictEqual(engine.callCount, 0);
    assert.strictEqual(run.skippedCalls.length, 2);
    assert.strictEqual(run.ended, true);
  });

  test('the legacy single-folder run stops on run.token as well', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const controller = new AlchemistTestController(() => engine);
    const mockController = (controller as any).controller;
    engine.during = () => pressStop(mockController);
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.join(FIX, 'multi-app', 'MainApp') }, name: 'ws', index: 0 }];
    try {
      await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
      assert.strictEqual(engine.cancels, 1);
    } finally {
      (vscode as any).workspace.workspaceFolders = [];
    }
  });

  for (const path_ of ['profile handler', 'runTestsForRequest'] as const) {
    const start = (controller: AlchemistTestController, mockController: any) => path_ === 'profile handler'
      ? triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token)
      : controller.runTestsForRequest(new vscode.TestRunRequest());

    test(`${path_}: onRunStart, one onResult per app with its app, then onRunEnd(false)`, async () => {
      const log: string[] = [];
      const { controller, mockController } = await makeController(new CountingEngine([[]], [makeEmpty()]), {
        onRunStart: () => log.push('start'),
        onResult: (_r, app) => log.push(`result ${app?.name}`),
        onRunEnd: c => log.push(`end ${c}`),
      });
      await start(controller, mockController);
      assert.deepStrictEqual(log, ['start', 'result MainApp', 'result MainApp.Test', 'end false']);
    });

    test(`${path_}: onRunEnd(true) on cancel`, async () => {
      const engine = new CountingEngine([[]], [makeEmpty()]);
      const log: string[] = [];
      const { controller, mockController } = await makeController(engine, {
        onRunStart: () => log.push('start'),
        onRunEnd: c => log.push(`end ${c}`),
      });
      engine.during = () => controller.gate.cancelCurrent();
      await start(controller, mockController);
      assert.deepStrictEqual(log, ['start', 'end true']);
      assert.strictEqual(engine.cancels, 1);
    });

    test(`${path_}: onRunEnd still fires, and the run ends, when the engine throws`, async () => {
      const engine = new CountingEngine([[]], [makeEmpty()]);
      engine.during = () => { throw new Error('runner died'); };
      const log: string[] = [];
      const { controller, mockController } = await makeController(engine, {
        onRunStart: () => log.push('start'),
        onRunEnd: c => log.push(`end ${c}`),
      });
      await assert.rejects(Promise.resolve(start(controller, mockController)), /runner died/);
      assert.deepStrictEqual(log, ['start', 'end false']);
      assert.strictEqual(mockController.__lastTestRun.ended, true);
    });
  }

  suite('onProgress', () => {
    const zero: TestEvent = { type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero', status: 'fail' };
    const unknown: TestEvent = { type: 'test', codeunit: 50100, method: 'NotInTheTree', name: 'Codeunit50100.NotInTheTree', status: 'pass' };

    test('fires once per reported test with a running count, between onRunStart and onRunEnd', async () => {
      const log: string[] = [];
      const { controller } = await makeController(new StubEngine([[doubles, zero]]), {
        onRunStart: () => log.push('start'),
        onProgress: done => log.push(`done ${done}`),
        onRunEnd: () => log.push('end'),
      });
      await controller.runTestsForRequest(new vscode.TestRunRequest());
      assert.deepStrictEqual(log, ['start', 'done 1', 'done 2', 'end']);
    });

    test('does not fire for a test the tree has no item for', async () => {
      const done: number[] = [];
      const { controller } = await makeController(new StubEngine([[unknown, doubles, unknown]]), { onProgress: n => done.push(n) });
      await controller.runTestsForRequest(new vscode.TestRunRequest());
      assert.deepStrictEqual(done, [1]);
    });

    test('a not-run and a skipped test count as done', async () => {
      const done: number[] = [];
      const lines: TestEvent[] = [{ ...doubles, status: 'error', notRun: true }, { ...zero, status: 'skipped' }];
      const { controller } = await makeController(new StubEngine([lines]), { onProgress: n => done.push(n) });
      await controller.runTestsForRequest(new vscode.TestRunRequest());
      assert.deepStrictEqual(done, [1, 2]);
    });

    test('the count starts again with the next run', async () => {
      const done: number[] = [];
      const { controller } = await makeController(new StubEngine([[doubles]]), { onProgress: n => done.push(n) });
      await controller.runTestsForRequest(new vscode.TestRunRequest());
      await controller.runTestsForRequest(new vscode.TestRunRequest());
      assert.deepStrictEqual(done, [1, 1]);
    });

    test('the legacy single-folder run reports progress too', async () => {
      const done: number[] = [];
      const { model } = await makeController(new StubEngine());
      const controller = new AlchemistTestController(() => new StubEngine([[doubles, zero]]), undefined, { onProgress: n => done.push(n) });
      await controller.refreshTestsFromModel(model);
      (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.join(FIX, 'multi-app', 'MainApp') }, name: 'ws', index: 0 }];
      try {
        await controller.runTestsForRequest(new vscode.TestRunRequest());
      } finally {
        (vscode as any).workspace.workspaceFolders = [];
      }
      assert.deepStrictEqual(done, [1, 2]);
    });
  });

  test('a phase from the engine reaches onPhase, before the test lines', async () => {
    const log: string[] = [];
    const engine = new StubEngine([[doubles]]);
    engine.phases = ['setup', 'compile', 'tests'];
    const { controller } = await makeController(engine, {
      onPhase: p => log.push(p),
      onProgress: n => log.push(`done ${n}`),
    });
    await controller.runTestsForRequest(new vscode.TestRunRequest());
    // Each app is its own request, with its own phases.
    const phases = log.filter(l => !l.startsWith('done'));
    assert.ok(phases.length >= 3, log.join());
    phases.forEach((p, i) => assert.strictEqual(p, ['setup', 'compile', 'tests'][i % 3], log.join()));
    assert.strictEqual(log[log.indexOf('done 1') - 1], 'tests', log.join());
  });

  test('the legacy single-folder run hands on phases too', async () => {
    const log: string[] = [];
    const { model } = await makeController(new StubEngine());
    const engine = new StubEngine([[]]);
    engine.phases = ['compile'];
    const controller = new AlchemistTestController(() => engine, undefined, { onPhase: p => log.push(p) });
    await controller.refreshTestsFromModel(model);
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.join(FIX, 'multi-app', 'MainApp') }, name: 'ws', index: 0 }];
    try {
      await controller.runTestsForRequest(new vscode.TestRunRequest());
    } finally {
      (vscode as any).workspace.workspaceFolders = [];
    }
    assert.deepStrictEqual(log, ['compile']);
  });

  test('with no runner neither onRunStart nor onRunEnd fires', async () => {
    const log: string[] = [];
    const controller = new AlchemistTestController(() => undefined, undefined, {
      onRunStart: () => log.push('start'),
      onRunEnd: () => log.push('end'),
    });
    await controller.runTestsForRequest(new vscode.TestRunRequest());
    assert.deepStrictEqual(log, []);
  });

  /** An engine whose requests end only when the test releases them. */
  class HeldEngine extends StubEngine {
    public log: string[] = [];
    public release: Array<() => void> = [];
    async runTests(req: RunTestsRequest, onTest?: (event: TestEvent) => void): Promise<ExecutionResult> {
      const n = this.release.length + 1;
      this.log.push(`begin ${n}`);
      await new Promise<void>(resolve => this.release.push(resolve));
      this.log.push(`end ${n}`);
      return super.runTests(req, onTest);
    }
  }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const appRequest = (mockController: any) => new vscode.TestRunRequest([findTestItem(mockController, 'ComputeDoubles')!]);

  test('two profile-handler runs started together do not overlap', async () => {
    const engine = new HeldEngine();
    const { mockController } = await makeController(engine);
    const token = new vscode.CancellationTokenSource().token;
    const first = mockController.__lastRunProfile.runHandler(appRequest(mockController), token);
    const second = mockController.__lastRunProfile.runHandler(appRequest(mockController), token);
    await settle();
    assert.deepStrictEqual(engine.log, ['begin 1'], 'the second run waits');
    assert.strictEqual(engine.canceled, false, 'and the first is not cancelled for it');

    engine.release[0]();
    await first;
    await settle();
    assert.deepStrictEqual(engine.log, ['begin 1', 'end 1', 'begin 2']);
    engine.release[1]();
    await second;
  });

  test('a save during a Test Explorer run waits for it and does not cancel it', async () => {
    const engine = new HeldEngine();
    const { controller, mockController } = await makeController(engine);
    const first = mockController.__lastRunProfile.runHandler(appRequest(mockController), new vscode.CancellationTokenSource().token);
    const save = controller.runTestsForRequest(appRequest(mockController), { affectedOnly: true });
    await settle();
    assert.deepStrictEqual(engine.log, ['begin 1']);
    assert.strictEqual(engine.canceled, false);
    engine.release[0]();
    await first;
    await settle();
    engine.release[1]();
    await save;
    assert.deepStrictEqual(engine.log, ['begin 1', 'end 1', 'begin 2', 'end 2']);
  });

  test('a newer save cancels the running save and runs when it has ended', async () => {
    const engine = new HeldEngine();
    const { controller, mockController } = await makeController(engine);
    const first = controller.runTestsForRequest(appRequest(mockController), { affectedOnly: true });
    await settle();
    const second = controller.runTestsForRequest(appRequest(mockController), { affectedOnly: true });
    await settle();
    assert.strictEqual(engine.canceled, true, 'the running save is cancelled');
    assert.deepStrictEqual(engine.log, ['begin 1']);
    engine.release[0]();
    await first;
    await settle();
    engine.release[1]();
    await second;
    assert.deepStrictEqual(engine.log, ['begin 1', 'end 1', 'begin 2', 'end 2']);
  });

  test('runApps runs the given apps in one TestRun; an app the tree does not know runs every app', async () => {
    const engine = new CountingEngine([[]], [makeEmpty()]);
    const { controller, model, mockController } = await makeController(engine);
    const testApp = model.getApps().find(a => a.name === 'MainApp.Test')!;

    await controller.runApps([testApp.id]);
    assert.strictEqual(engine.callCount, 1);
    assert.deepStrictEqual(mockController.__lastTestRun.request.include.map((i: vscode.TestItem) => i.id), [`app-${testApp.id}`]);

    await controller.runApps(['00000000-0000-0000-0000-000000000000']);
    assert.strictEqual(engine.callCount, 3, 'both apps');

    await controller.runApps([]);
    assert.strictEqual(engine.callCount, 3, 'no app, no run');
  });
});

suite('AlchemistTestController: the runner list (AL Runner #10245)', () => {
  const testAppPath = path.join(FIX, 'multi-app', 'MainApp.Test');
  const file = path.join(testAppPath, 'src', 'SomeTest.Codeunit.al').replace(/\\/g, '/');
  const entry = (line: number, method: string): ListedTest =>
    ({ codeunit: 50100, codeunitName: 'SomeTestCodeunit', column: 15, file, line, method, name: `Codeunit50100.${method}` });
  /** What the runner lists for the fixture: the scan's two tests at their procedure lines. */
  const agreeing = [entry(10, 'ComputeDoubles'), entry(22, 'ComputeZero')];
  const withHidden = [...agreeing, entry(30, 'Hidden')];
  /** A lister giving `tests` for the test app and nothing for the other. */
  const lister = (tests: ListedTest[] | undefined) => async (appPath: string) => appPath === testAppPath ? tests : [];
  const hiddenId = testItemId('22222222-2222-2222-2222-222222222222', 50100, 'Hidden');
  const doublesId = testItemId('22222222-2222-2222-2222-222222222222', 50100, 'ComputeDoubles');

  async function make(listTests?: (appPath: string) => Promise<ListedTest[] | undefined>, engine = new StubEngine()) {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    const controller = new AlchemistTestController(() => engine, model, {}, { listTests });
    return { controller, model };
  }

  test('without a lister the tree is the scan', async () => {
    const { controller, model } = await make();
    await controller.refreshTestsFromModel(model);
    assert.strictEqual(controller.getTestItemsById().size, 2);
    assert.strictEqual(controller.getTestItemsById().get(doublesId)!.range!.start.line, 8, 'the [Test] line');
  });

  test('a test only the runner lists is in the tree, on its procedure line', async () => {
    const { controller, model } = await make(lister(withHidden));
    await controller.refreshTestsFromModel(model);
    const hidden = controller.getTestItemsById().get(hiddenId);
    assert.ok(hidden, 'the listed test has an item');
    assert.strictEqual(hidden.range!.start.line, 29);
    assert.strictEqual(hidden.uri!.fsPath, vscode.Uri.file(path.join(testAppPath, 'src', 'SomeTest.Codeunit.al')).fsPath);
    assert.strictEqual(controller.getTestItemsById().get(doublesId)!.range!.start.line, 9);
  });

  test('a list that agrees with the scan does not rebuild the items', async () => {
    let answer!: (t: ListedTest[]) => void;
    const { controller, model } = await make(async appPath => appPath === testAppPath ? new Promise(r => { answer = r; }) : []);
    const refreshing = controller.refreshTestsFromModel(model);
    await new Promise(r => setImmediate(r));
    const before = controller.getTestItemsById().get(doublesId);
    assert.ok(before, 'the scan shows before the runner answers');
    answer(agreeing);
    await refreshing;
    assert.strictEqual(controller.getTestItemsById().get(doublesId), before);
  });

  test('a tree that changed tells the sink which tests it still has, so a removed test loses its bucket', async () => {
    let listed = withHidden;
    const { controller, model } = await make(async appPath => appPath === testAppPath ? listed : []);
    await controller.refreshTestsFromModel(model);
    const kept: Array<[boolean, boolean]> = [];
    controller.setDecorationManager({ setTestValues: () => {}, keepTests: has => { kept.push([has(hiddenId), has(doublesId)]); } });
    listed = agreeing;
    await controller.refreshTestsFromModel(model);
    assert.deepStrictEqual(kept, [[false, true]]);
  });

  test('an app the runner gives no list for leaves the scan', async () => {
    const { controller, model } = await make(lister(undefined));
    await controller.refreshTestsFromModel(model);
    assert.strictEqual(controller.getTestItemsById().size, 2);
    assert.strictEqual(controller.getTestItemsById().get(hiddenId), undefined);
  });

  test('a second refresh with the same scan and the same list rebuilds nothing', async () => {
    const { controller, model } = await make(lister(withHidden));
    await controller.refreshTestsFromModel(model);
    const before = controller.getTestItemsById().get(hiddenId);
    await controller.refreshTestsFromModel(model);
    assert.ok(before);
    assert.strictEqual(controller.getTestItemsById().get(hiddenId), before, 'the list is not flipped back to the scan');
  });

  test('a slow first listing does not overwrite a newer refresh', async () => {
    let answerFirst!: (t: ListedTest[]) => void;
    let calls = 0;
    const { controller, model } = await make(async appPath => {
      if (appPath !== testAppPath) { return []; }
      return ++calls === 1 ? new Promise<ListedTest[]>(r => { answerFirst = r; }) : [...agreeing, entry(40, 'Fresh')];
    });
    const first = controller.refreshTestsFromModel(model);
    await controller.refreshTestsFromModel(model);
    answerFirst([...agreeing, entry(30, 'Stale')]);
    await first;
    const ids = [...controller.getTestItemsById().keys()];
    assert.ok(ids.some(id => id.endsWith('-Fresh')), ids.join());
    assert.ok(!ids.some(id => id.endsWith('-Stale')), ids.join());
  });

  test('a scan that changed keeps the tests only the runner listed, until the next list answers', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-tree-'));
    try {
      fs.cpSync(path.join(FIX, 'multi-app'), root, { recursive: true });
      const al = path.join(root, 'MainApp.Test', 'src', 'SomeTest.Codeunit.al');
      const listed = withHidden.map(t => ({ ...t, file: al }));
      let answers = true;
      const model = new WorkspaceModel([root]);
      await model.scan();
      const controller = new AlchemistTestController(() => new StubEngine(), model, {}, {
        listTests: async appPath => !answers ? new Promise<undefined>(() => {}) : appPath.endsWith('MainApp.Test') ? listed : [],
      });
      await controller.refreshTestsFromModel(model);
      const labels = () => [...controller.getTestItemsById().values()].map(i => i.label).sort();
      assert.deepStrictEqual(labels(), ['ComputeDoubles', 'ComputeZero', 'Hidden']);

      // An edit adds a test the scan finds; the listing waits behind the save's run.
      fs.writeFileSync(al, fs.readFileSync(al, 'utf8').replace(/\}\s*$/, '    [Test]\r\n    procedure Added()\r\n    begin\r\n    end;\r\n}\r\n'));
      answers = false;
      void controller.refreshTestsFromModel(model);
      assert.deepStrictEqual(labels(), ['Added', 'ComputeDoubles', 'ComputeZero', 'Hidden']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a scan that changed keeps a codeunit only the runner listed while its file is there', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-tree-'));
    try {
      fs.cpSync(path.join(FIX, 'multi-app'), root, { recursive: true });
      const al = path.join(root, 'MainApp.Test', 'src', 'SomeTest.Codeunit.al');
      // The scan does not see a [Test] that shares its line.
      const unseen = path.join(root, 'MainApp.Test', 'src', 'Unseen.Codeunit.al');
      fs.writeFileSync(unseen, 'codeunit 50101 Unseen\r\n{\r\n    Subtype = Test;\r\n    [Test] // note\r\n    procedure Hidden()\r\n    begin\r\n    end;\r\n}\r\n');
      const listed: ListedTest[] = [
        ...agreeing.map(t => ({ ...t, file: al })),
        { codeunit: 50101, codeunitName: 'Unseen', column: 15, file: unseen, line: 5, method: 'Hidden', name: 'Codeunit50101.Hidden' },
      ];
      let answers = true;
      const model = new WorkspaceModel([root]);
      await model.scan();
      const controller = new AlchemistTestController(() => new StubEngine(), model, {}, {
        listTests: async appPath => !answers ? new Promise<undefined>(() => {}) : appPath.endsWith('MainApp.Test') ? listed : [],
      });
      await controller.refreshTestsFromModel(model);
      const labels = () => [...controller.getTestItemsById().values()].map(i => i.label).sort();
      assert.deepStrictEqual(labels(), ['ComputeDoubles', 'ComputeZero', 'Hidden']);

      const addTest = (name: string) =>
        fs.writeFileSync(al, fs.readFileSync(al, 'utf8').replace(/\}\s*$/, `    [Test]\r\n    procedure ${name}()\r\n    begin\r\n    end;\r\n}\r\n`));
      answers = false;
      addTest('Added');
      void controller.refreshTestsFromModel(model);
      assert.deepStrictEqual(labels(), ['Added', 'ComputeDoubles', 'ComputeZero', 'Hidden']);

      // Its file is gone: so is the codeunit.
      fs.rmSync(unseen);
      addTest('Later');
      void controller.refreshTestsFromModel(model);
      assert.deepStrictEqual(labels(), ['Added', 'ComputeDoubles', 'ComputeZero', 'Later']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a test line for a test only the runner lists is reported on the run', async () => {
    const hidden: TestEvent = { type: 'test', codeunit: 50100, method: 'Hidden', name: 'Codeunit50100.Hidden', status: 'pass' };
    const engine = new StubEngine([[], [hidden]], [makeEmpty(), makeEmpty()]);
    const { controller, model } = await make(lister(withHidden), engine);
    await controller.refreshTestsFromModel(model);
    const mockController = (controller as any).controller;
    const run = await triggerRun(mockController, new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);
    assert.deepStrictEqual(run.passedCalls.map((c: any) => c.item.label), ['Hidden']);
  });
});
