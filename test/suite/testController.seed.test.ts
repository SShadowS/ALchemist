import * as vscode from 'vscode';
import * as assert from 'assert';
import * as path from 'path';
import { AlchemistTestController } from '../../src/testing/testController';
import { ExecutionEngine, RunTestsRequest } from '../../src/execution/executionEngine';
import { ExecutionResult } from '../../src/runner/outputParser';
import { WorkspaceModel } from '../../src/workspace/workspaceModel';

const FIX = path.resolve(__dirname, '../../../test/fixtures');

/** Records every request. Answers the seed asked for, else a new draw: 41 and up, one per call. */
class Engine implements Partial<ExecutionEngine> {
  reqs: RunTestsRequest[] = [];
  seeded = true;
  async runTests(req: RunTestsRequest): Promise<ExecutionResult> {
    this.reqs.push(req);
    return {
      mode: 'test', tests: [], messages: [], stderrOutput: [], summary: { passed: 0, failed: 0, errors: 0, total: 0 },
      coverage: [], exitCode: 0, durationMs: 1, capturedValues: [], cached: false, iterations: [],
      ...(this.seeded && { seed: req.seed ?? 40 + this.reqs.length }),
    };
  }
  async listTests() { return undefined; }
  isHealthy() { return true; }
  async cancel() {}
  async stop() { return true; }
  async dispose() {}
}

async function setup(engine: Engine) {
  const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
  await model.scan();
  const controller = new AlchemistTestController(() => engine as unknown as ExecutionEngine, model, {}, { profileDir: () => path.join(path.sep, 'p') });
  await controller.refreshTestsFromModel(model);
  const item = (label: string) => [...controller.getTestItemsById().values()].find(i => i.label === label)!;
  return { controller, item };
}

suite('TestController: Run Again with Same Seed', () => {
  test('a rerun sends the seed of the last run, with the same selection', async () => {
    const engine = new Engine();
    const { controller, item } = await setup(engine);
    assert.strictEqual(controller.hasSeed, false);
    await controller.runTestsForRequest(new vscode.TestRunRequest([item('ComputeDoubles')]));
    assert.strictEqual(engine.reqs.length, 1);
    assert.ok(!('seed' in engine.reqs[0]));
    assert.strictEqual(controller.hasSeed, true);
    await controller.rerunWithSeed();
    assert.strictEqual(engine.reqs.length, 2);
    const { seed, ...rest } = engine.reqs[1];
    assert.strictEqual(seed, 41);
    assert.deepStrictEqual(rest, engine.reqs[0]);
    assert.deepStrictEqual(rest.excludeTestsExact, ['Codeunit50100.ComputeZero']);
  });

  test('each app gets its own seed, and an affected-only run is rerun in full', async () => {
    const engine = new Engine();
    const { controller } = await setup(engine);
    await controller.runTestsForRequest(new vscode.TestRunRequest(), { affectedOnly: true });
    assert.deepStrictEqual(engine.reqs.map(r => r.affectedOnly), [true, true]);
    await controller.rerunWithSeed();
    assert.deepStrictEqual(engine.reqs.slice(2).map(r => r.seed), [41, 42]);
    assert.deepStrictEqual(engine.reqs.slice(2).map(r => r.sourcePaths), engine.reqs.slice(0, 2).map(r => r.sourcePaths));
    assert.ok(engine.reqs.slice(2).every(r => !('affectedOnly' in r)));
  });

  test('a rerun can be rerun: the seeds stay', async () => {
    const engine = new Engine();
    const { controller } = await setup(engine);
    await controller.runTestsForRequest(new vscode.TestRunRequest());
    await controller.rerunWithSeed();
    await controller.rerunWithSeed();
    assert.deepStrictEqual(engine.reqs.map(r => r.seed), [undefined, undefined, 41, 42, 41, 42]);
  });

  test('the next ordinary run sends no seed and its draw replaces the old one', async () => {
    const engine = new Engine();
    const { controller } = await setup(engine);
    await controller.runTestsForRequest(new vscode.TestRunRequest());
    await controller.runTestsForRequest(new vscode.TestRunRequest());
    assert.ok(engine.reqs.every(r => !('seed' in r)));
    await controller.rerunWithSeed();
    assert.deepStrictEqual(engine.reqs.slice(4).map(r => r.seed), [43, 44]);
  });

  test('a profile run takes no seed and is not the run that is repeated', async () => {
    const engine = new Engine();
    const { controller, item } = await setup(engine);
    await controller.runTestsForRequest(new vscode.TestRunRequest([item('ComputeDoubles')]));
    await controller.profileTests([item('ComputeZero')]);
    assert.ok(!('seed' in engine.reqs[1]));
    await controller.rerunWithSeed();
    assert.strictEqual(engine.reqs[2].seed, 41);
    assert.ok(!('profile' in engine.reqs[2]));
    assert.deepStrictEqual(engine.reqs[2].excludeTestsExact, ['Codeunit50100.ComputeZero']);
  });

  test('a runner that names no seed: nothing to repeat, and a rerun sends nothing', async () => {
    const engine = new Engine();
    engine.seeded = false;
    const { controller } = await setup(engine);
    await controller.runTestsForRequest(new vscode.TestRunRequest());
    assert.strictEqual(controller.hasSeed, false);
    await controller.rerunWithSeed();
    assert.strictEqual(engine.reqs.length, 2);
  });

  test('forgetSeeds: nothing to repeat until the next run', async () => {
    const engine = new Engine();
    const { controller } = await setup(engine);
    await controller.runTestsForRequest(new vscode.TestRunRequest());
    controller.forgetSeeds();
    assert.strictEqual(controller.hasSeed, false);
    await controller.rerunWithSeed();
    assert.strictEqual(engine.reqs.length, 2);
  });

  test('without a workspace model the seed goes by the folder', async () => {
    const engine = new Engine();
    const controller = new AlchemistTestController(() => engine as unknown as ExecutionEngine);
    (vscode as any).workspace.workspaceFolders = [{ uri: vscode.Uri.file(path.join(FIX, 'multi-app', 'MainApp.Test')) }];
    try {
      await controller.runTestsForRequest(new vscode.TestRunRequest());
      await controller.rerunWithSeed();
    } finally {
      (vscode as any).workspace.workspaceFolders = [];
    }
    assert.deepStrictEqual(engine.reqs.map(r => r.seed), [undefined, 41]);
  });
});
