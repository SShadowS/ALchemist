import * as assert from 'assert';
import * as path from 'path';
import { WorkspaceModel } from '../../src/workspace/workspaceModel';
import { planSaveRuns, planRun, saveScope } from '../../src/testing/saveRouting';

const FIX = path.resolve(__dirname, '../../../test/fixtures');

suite('saveRouting.saveScope', () => {
  const scopeOf = (value: unknown) => saveScope({ get: (key: string) => (key === 'runOnSave' ? value : 'not read') });

  test('the three values read as themselves', () => {
    assert.strictEqual(scopeOf('affected'), 'affected');
    assert.strictEqual(scopeOf('all'), 'all');
    assert.strictEqual(scopeOf('off'), 'off');
  });

  test('a boolean from before the rename: false is off, true is affected', () => {
    assert.strictEqual(scopeOf(false), 'off');
    assert.strictEqual(scopeOf(true), 'affected');
  });

  test('anything else is affected', () => {
    for (const value of ['current', 'ALL', '', undefined, null, 0]) {
      assert.strictEqual(scopeOf(value), 'affected', String(value));
    }
  });
});

suite('saveRouting.planSaveRuns (fallback tier)', () => {
  test('saving a file in MainApp triggers runs in MainApp + MainApp.Test', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'multi-app/MainApp/src/SomeCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'affected');
    const appNames = plan.map(p => p.appName).sort();
    assert.deepStrictEqual(appNames, ['MainApp', 'MainApp.Test']);
  });

  test('saving a file in MainApp.Test triggers run only in MainApp.Test', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'multi-app/MainApp.Test/src/SomeTest.Codeunit.al');
    const plan = planSaveRuns(file, model, 'affected');
    assert.strictEqual(plan.length, 1);
    assert.strictEqual(plan[0].appName, 'MainApp.Test');
  });

  test('scope=all returns every app regardless of saved file location', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'multi-app/MainApp/src/SomeCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'all');
    const appNames = plan.map(p => p.appName).sort();
    assert.deepStrictEqual(appNames, ['MainApp', 'MainApp.Test']);
  });

  test('scope=off returns empty', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'multi-app/MainApp/src/SomeCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'off');
    assert.deepStrictEqual(plan, []);
  });

  test('file outside any app returns empty plan', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'no-app/Scratch.al');
    const plan = planSaveRuns(file, model, 'affected');
    assert.deepStrictEqual(plan, []);
  });

  test('single-app workspace: save in that app runs its tests', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'single-app')]);
    await model.scan();

    const file = path.join(FIX, 'single-app/src/OnlyCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'affected');
    assert.strictEqual(plan.length, 1);
    assert.strictEqual(plan[0].appName, 'SingleApp');
  });

  // --- Extra tests (self-review: "more tests is better") ---

  test('plan entries have unique appIds (no duplicates from transitive convergence)', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'multi-app/MainApp/src/SomeCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'affected');
    const ids = plan.map(p => p.appId);
    const uniqueIds = [...new Set(ids)];
    assert.deepStrictEqual(ids.sort(), uniqueIds.sort(), 'No duplicate appIds in plan');
  });

  test('plan entries include appPath for each returned app', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'multi-app/MainApp/src/SomeCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'affected');
    for (const entry of plan) {
      assert.ok(entry.appPath, `appPath should be non-empty for app ${entry.appName}`);
      assert.ok(typeof entry.appPath === 'string');
    }
  });

  test('scope=all returns unique appIds (no duplicates)', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'multi-app/MainApp/src/SomeCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'all');
    const ids = plan.map(p => p.appId);
    const uniqueIds = [...new Set(ids)];
    assert.deepStrictEqual(ids.sort(), uniqueIds.sort(), 'No duplicate appIds in scope=all plan');
  });

  test('scope=off returns empty even for file outside any app', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();

    const file = path.join(FIX, 'no-app/Scratch.al');
    const plan = planSaveRuns(file, model, 'off');
    assert.deepStrictEqual(plan, []);
  });

  test('scope=all with single-app workspace returns that single app', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'single-app')]);
    await model.scan();

    const file = path.join(FIX, 'single-app/src/OnlyCodeunit.Codeunit.al');
    const plan = planSaveRuns(file, model, 'all');
    assert.strictEqual(plan.length, 1);
    assert.strictEqual(plan[0].appName, 'SingleApp');
  });

  test('SaveRunPlan entries carry all required fields (appId, appName, appPath)', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'single-app')]);
    await model.scan();

    const file = path.join(FIX, 'single-app/src/OnlyCodeunit.Codeunit.al');
    const [entry] = planSaveRuns(file, model, 'affected');
    assert.ok(entry.appId, 'appId should be set');
    assert.ok(entry.appName, 'appName should be set');
    assert.ok(entry.appPath, 'appPath should be set');
    assert.strictEqual(entry.appName, 'SingleApp');
    assert.strictEqual(entry.appId, '33333333-3333-3333-3333-333333333333');
  });
});

suite('saveRouting.planRun', () => {
  const MAIN = '11111111-1111-1111-1111-111111111111';
  const TEST = '22222222-2222-2222-2222-222222222222';
  const mainFile = path.join(FIX, 'multi-app/MainApp/src/SomeCodeunit.Codeunit.al');
  const testFile = path.join(FIX, 'multi-app/MainApp.Test/src/SomeTest.Codeunit.al');
  const outside = path.join(FIX, 'no-app/Scratch.al');
  let model: WorkspaceModel;

  suiteSetup(async () => {
    model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
  });

  const tests = (plan: ReturnType<typeof planRun>) => {
    if (plan.kind !== 'tests') { throw new Error(`expected a tests plan, got ${plan.kind}`); }
    return { appIds: [...plan.appIds].sort(), affectedOnly: plan.affectedOnly };
  };

  test('a clean scratch file runs as scratch, whatever the scope', () => {
    for (const scope of ['affected', 'all', 'off'] as const) {
      assert.deepStrictEqual(planRun(outside, true, false, scope, model), { kind: 'scratch' }, scope);
    }
  });

  test('a dirty scratch file is saved first when run on save is on, and run directly when it is off', () => {
    assert.deepStrictEqual(planRun(outside, true, true, 'affected', model), { kind: 'saveFirst' });
    assert.deepStrictEqual(planRun(outside, true, true, 'off', model), { kind: 'scratch' });
  });

  test('a dirty app file with run on save on is only saved: the save runs it', () => {
    assert.deepStrictEqual(planRun(mainFile, false, true, 'affected', model), { kind: 'saveFirst' });
    assert.deepStrictEqual(planRun(mainFile, false, true, 'all', model), { kind: 'saveFirst' });
  });

  test('a dirty app file with run on save off gets the affected tests of its app and dependents', () => {
    assert.deepStrictEqual(tests(planRun(mainFile, false, true, 'off', model)), { appIds: [MAIN, TEST], affectedOnly: true });
  });

  test('a clean app file gets the affected tests of its app and the apps that depend on it', () => {
    assert.deepStrictEqual(tests(planRun(mainFile, false, false, 'affected', model)), { appIds: [MAIN, TEST], affectedOnly: true });
    assert.deepStrictEqual(tests(planRun(testFile, false, false, 'affected', model)), { appIds: [TEST], affectedOnly: true });
    assert.deepStrictEqual(tests(planRun(testFile, false, false, 'off', model)), { appIds: [TEST], affectedOnly: true });
  });

  test("scope 'all' gets every test of every app", () => {
    assert.deepStrictEqual(tests(planRun(testFile, false, false, 'all', model)), { appIds: [MAIN, TEST], affectedOnly: false });
  });

  test('a file outside every app is notInApp, dirty or clean, in every scope', () => {
    for (const scope of ['affected', 'all', 'off'] as const) {
      for (const dirty of [true, false]) {
        assert.deepStrictEqual(planRun(outside, false, dirty, scope, model), { kind: 'notInApp' }, `${scope} dirty=${dirty}`);
      }
    }
  });
});
