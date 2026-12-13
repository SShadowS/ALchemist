import * as vscode from 'vscode';
import * as assert from 'assert';
import * as path from 'path';
import { AlchemistTestController, RunListener, profileFileName } from '../../src/testing/testController';
import { ExecutionEngine, RunTestsRequest } from '../../src/execution/executionEngine';
import { ExecutionResult } from '../../src/runner/outputParser';
import { TestEvent, FileCoverage as ProtoFileCoverage } from '../../src/execution/protocolV2Types';
import { WorkspaceModel } from '../../src/workspace/workspaceModel';

const FIX = path.resolve(__dirname, '../../../test/fixtures');
const DIR = path.join(path.sep, 'store', 'profiles');

const empty = (overrides: Partial<ExecutionResult> = {}): ExecutionResult => ({
  mode: 'test', tests: [], messages: [], stderrOutput: [], summary: { passed: 0, failed: 0, errors: 0, total: 0 },
  coverage: [], exitCode: 0, durationMs: 1, capturedValues: [], cached: false, iterations: [], ...overrides,
});

const doubles: TestEvent = {
  type: 'test', codeunit: 50100, method: 'ComputeDoubles', name: 'Codeunit50100.ComputeDoubles', status: 'pass', durationMs: 1,
  capturedValues: [{ scopeName: 'S', variableName: 'x', value: 1, statementId: 0 }],
};
const zero: TestEvent = { type: 'test', codeunit: 50100, method: 'ComputeZero', name: 'Codeunit50100.ComputeZero', status: 'fail', message: 'boom' };
const coverage: ProtoFileCoverage[] = [{ file: 'src/A.al', lines: [], statements: [{ id: 0, scope: 'S', line: 5, column: 1, hits: 1 }] }];

/** Records every request; the test app (the second call) streams `events` and answers with its profile file. */
class Engine implements Partial<ExecutionEngine> {
  reqs: RunTestsRequest[] = [];
  constructor(private readonly events: TestEvent[] = [doubles, zero], private readonly onCall?: (n: number) => void) {}
  async runTests(req: RunTestsRequest, onTest?: (e: TestEvent) => void): Promise<ExecutionResult> {
    this.reqs.push(req);
    const events = this.reqs.length === 2 ? this.events : [];
    events.forEach(e => onTest?.(e));
    this.onCall?.(this.reqs.length);
    return empty({ testEvents: events, coverageV2: coverage, ...(req.profile && { profileFiles: [req.profile.path] }) });
  }
  async listTests() { return undefined; }
  isHealthy() { return true; }
  async cancel() {}
  async stop() { return true; }
  async dispose() {}
}

async function setup(engine: Engine, listener: Partial<RunListener> = {}, withDir = true) {
  const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
  await model.scan();
  let dirCalls = 0;
  const controller = new AlchemistTestController(() => engine as unknown as ExecutionEngine, model, listener,
    withDir ? { profileDir: () => { dirCalls++; return DIR; } } : {});
  await controller.refreshTestsFromModel(model);
  const setTestValues: string[] = [];
  controller.setDecorationManager({ setTestValues: b => { setTestValues.push(b.id); } });
  const mock = (controller as any).controller;
  const profile = (label: string) => mock.__runProfiles.find((p: any) => p.label === label);
  const item = (label: string) => [...controller.getTestItemsById().values()].find(i => i.label === label)!;
  const run = async (label: string, request = new vscode.TestRunRequest(), token = new vscode.CancellationTokenSource().token) => {
    await profile(label).runHandler(request, token);
    return mock.__lastTestRun;
  };
  return { controller, mock, profile, item, run, setTestValues, dirCalls: () => dirCalls };
}

suite('TestController: Profile Tests', () => {
  test('three profiles: Run Tests (Run, default), Debug Tests (Debug), Profile Tests (Run, not default)', async () => {
    const { mock, controller } = await setup(new Engine());
    assert.deepStrictEqual(mock.__runProfiles.map((p: any) => [p.label, p.kind, p.isDefault]), [
      ['Run Tests', vscode.TestRunProfileKind.Run, true],
      ['Debug Tests', vscode.TestRunProfileKind.Debug, false],
      ['Profile Tests', vscode.TestRunProfileKind.Run, false],
    ]);
    assert.strictEqual(controller.profileProfile, mock.__runProfiles[2]);
  });

  test('a profile run of one test: one request, a .alcpuprofile path in the folder, no values or coverage, the normal selection', async () => {
    const engine = new Engine();
    const { run, item } = await setup(engine);
    await run('Run Tests', new vscode.TestRunRequest([item('ComputeDoubles')]));
    const normal = engine.reqs[0];
    engine.reqs = [];
    await run('Profile Tests', new vscode.TestRunRequest([item('ComputeDoubles')]));
    assert.strictEqual(engine.reqs.length, 1);
    const req = engine.reqs[0];
    assert.strictEqual(path.dirname(req.profile!.path), DIR);
    assert.ok(req.profile!.path.endsWith('.alcpuprofile'));
    assert.strictEqual(req.captureValues, false);
    for (const key of ['coverage', 'perTestCoverage', 'iterationTracking', 'affectedOnly'] as const) { assert.ok(!(key in req), key); }
    for (const key of ['testsExact', 'excludeTestsExact', 'runSelectedOnly'] as const) {
      assert.deepStrictEqual(req[key], normal[key], key);
    }
    assert.deepStrictEqual(req.sourcePaths, normal.sourcePaths);
  });

  test('profileDir is asked once per run; two apps get two different paths', async () => {
    const engine = new Engine();
    const { run, dirCalls } = await setup(engine);
    await run('Profile Tests');
    assert.strictEqual(dirCalls(), 1);
    assert.strictEqual(engine.reqs.length, 2);
    assert.deepStrictEqual(engine.reqs.map(r => path.basename(r.profile!.path)), ['1-MainApp.alcpuprofile', '2-MainApp.Test.alcpuprofile']);
  });

  test('a profile run reports its tests, hands each result on as profiled, and paints nothing', async () => {
    const results: Array<[string | undefined, boolean | undefined]> = [];
    const { run, setTestValues, controller } = await setup(new Engine(), { onResult: (_r, app, profiled) => { results.push([app?.name, profiled]); } });
    const testRun = await run('Profile Tests');
    assert.deepStrictEqual(testRun.passedCalls.map((c: any) => c.item.label), ['ComputeDoubles']);
    assert.deepStrictEqual(testRun.failedCalls.map((c: any) => c.item.label), ['ComputeZero']);
    assert.deepStrictEqual(results, [['MainApp', true], ['MainApp.Test', true]]);
    assert.deepStrictEqual(setTestValues, []);
    assert.deepStrictEqual(controller.lastCoverage, []);
    assert.strictEqual(testRun.coverageCalls.length, 0);
  });

  test('onProfiles gets every file once, after the last app and before onRunEnd', async () => {
    const calls: string[] = [];
    let files: string[] | undefined;
    const { run } = await setup(new Engine(), {
      onResult: (_r, app) => { calls.push(`result ${app?.name}`); },
      onProfiles: f => { calls.push('profiles'); files = f; },
      onRunEnd: () => { calls.push('end'); },
    });
    await run('Profile Tests');
    assert.deepStrictEqual(calls, ['result MainApp', 'result MainApp.Test', 'profiles', 'end']);
    assert.deepStrictEqual(files!.map(f => path.basename(f)), ['1-MainApp.alcpuprofile', '2-MainApp.Test.alcpuprofile']);
  });

  test('a cancelled profile run does not call onProfiles', async () => {
    const tokenSrc = new vscode.CancellationTokenSource();
    let called = false;
    const { run } = await setup(new Engine(undefined, () => tokenSrc.cancel()), { onProfiles: () => { called = true; } });
    await run('Profile Tests', new vscode.TestRunRequest(), tokenSrc.token);
    assert.strictEqual(called, false);
  });

  test('a normal run is unchanged: no profile, not profiled, no onProfiles', async () => {
    const engine = new Engine();
    const profiled: Array<boolean | undefined> = [];
    let called = false;
    const { run, dirCalls } = await setup(engine, { onResult: (_r, _a, p) => { profiled.push(p); }, onProfiles: () => { called = true; } });
    await run('Run Tests');
    assert.ok(engine.reqs.every(r => !('profile' in r) && r.captureValues === true));
    assert.ok(profiled.every(p => p !== true));
    assert.strictEqual(called, false);
    assert.strictEqual(dirCalls(), 0);
  });

  test('without a profileDir option a profile run is an ordinary run', async () => {
    const engine = new Engine();
    let called = false;
    const { run } = await setup(engine, { onProfiles: () => { called = true; } }, false);
    await run('Profile Tests');
    assert.ok(engine.reqs.every(r => !('profile' in r) && r.captureValues === true));
    assert.strictEqual(called, false);
  });

  test('profileTests profiles the given items through the gate', async () => {
    const engine = new Engine();
    const { controller, item } = await setup(engine);
    await controller.profileTests([item('ComputeZero')]);
    assert.strictEqual(engine.reqs.length, 1);
    assert.ok(engine.reqs[0].profile!.path.endsWith('.alcpuprofile'));
    assert.deepStrictEqual(engine.reqs[0].excludeTestsExact, ['Codeunit50100.ComputeDoubles']);
  });

  test('without a workspace model the profile goes to tests.alcpuprofile', async () => {
    const engine = new Engine();
    // The fallback is the only call, so make it stream like the test app.
    engine.reqs.push({ sourcePaths: [] });
    let files: string[] | undefined;
    const controller = new AlchemistTestController(() => engine as unknown as ExecutionEngine, undefined,
      { onProfiles: f => { files = f; } }, { profileDir: () => DIR });
    (vscode as any).workspace.workspaceFolders = [{ uri: vscode.Uri.file(path.join(FIX, 'multi-app', 'MainApp.Test')) }];
    try {
      await controller.profileTests([]);
    } finally {
      (vscode as any).workspace.workspaceFolders = [];
    }
    const req = engine.reqs[1];
    assert.strictEqual(req.profile!.path, path.join(DIR, 'tests.alcpuprofile'));
    assert.strictEqual(req.captureValues, false);
    assert.ok(!('coverage' in req));
    assert.deepStrictEqual(files, [path.join(DIR, 'tests.alcpuprofile')]);
  });
});

suite('profileFileName', () => {
  test('position, then the app name with every other run of characters as _', () => {
    assert.strictEqual(profileFileName(1, 'My App: Test'), '1-My_App_Test.alcpuprofile');
    assert.strictEqual(profileFileName(3, 'A.b-c_d'), '3-A.b-c_d.alcpuprofile');
    assert.strictEqual(profileFileName(2, 'Ünï cødé'), '2-_n_c_d_.alcpuprofile');
  });

  test('no app name: tests.alcpuprofile', () => {
    assert.strictEqual(profileFileName(1, undefined), 'tests.alcpuprofile');
  });
});
