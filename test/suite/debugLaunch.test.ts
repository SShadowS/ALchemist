import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { buildDebugConfiguration } from '../../src/debug/debugLaunch';
import { AlchemistTestController, exactTestName } from '../../src/testing/testController';
import { WorkspaceModel } from '../../src/workspace/workspaceModel';

const FIX = path.resolve(__dirname, '../../../test/fixtures');

suite('buildDebugConfiguration', () => {
  const WS = path.resolve('/ws');

  test('names the alchemist debug type and a launch request', () => {
    const config = buildDebugConfiguration({ bundleDir: WS });
    assert.strictEqual(config.type, 'alchemist');
    assert.strictEqual(config.request, 'launch');
    assert.strictEqual(config.bundleDir, WS);
  });

  test('a selected test names the session and carries its exact filter', () => {
    const config = buildDebugConfiguration({ bundleDir: WS, testName: 'TestCustomerInsert', testFilter: 'Codeunit50100.TestCustomerInsert' });
    assert.strictEqual(config.testFilter, 'Codeunit50100.TestCustomerInsert');
    assert.ok(String(config.name).includes('TestCustomerInsert'));
  });

  test('a name without an exact filter sends no filter', () => {
    const config = buildDebugConfiguration({ bundleDir: WS, testName: 'MainApp.Test' });
    assert.ok(!('testFilter' in config));
  });

  test('no selected test omits testFilter entirely', () => {
    const config = buildDebugConfiguration({ bundleDir: WS });
    assert.ok(!('testFilter' in config), 'an absent filter must not be sent as undefined');
  });

  test('an explicit sourcePaths list is carried onto the configuration', () => {
    const mainApp = path.join(WS, 'MainApp');
    const dep = path.join(WS, 'Dep');
    const config = buildDebugConfiguration({ bundleDir: WS, sourcePaths: [mainApp, dep] });
    assert.deepStrictEqual(config.sourcePaths, [mainApp, dep]);
    // bundleDir is kept too, for compatibility with the single-directory
    // shape upstream's own docs still show.
    assert.strictEqual(config.bundleDir, WS);
  });

  test('an empty sourcePaths list is omitted, not sent as []', () => {
    const config = buildDebugConfiguration({ bundleDir: WS, sourcePaths: [] });
    assert.ok(!('sourcePaths' in config), 'an empty list must not win over bundleDir inside resolveSourcePaths');
  });

  test('no sourcePaths given omits the property entirely', () => {
    const config = buildDebugConfiguration({ bundleDir: WS });
    assert.ok(!('sourcePaths' in config));
  });
});

suite('exactTestName', () => {
  const APP = '11111111-2222-3333-4444-555555555555';
  test('a test item gives Codeunit<id>.<method>', () => {
    assert.strictEqual(exactTestName({ id: `test-${APP}-50100-ComputeDoubles` }), 'Codeunit50100.ComputeDoubles');
  });
  test('a method name with dashes or spaces is kept whole', () => {
    assert.strictEqual(exactTestName({ id: `test-${APP}-50100-Space Step-2` }), 'Codeunit50100.Space Step-2');
  });
  test('an app item, a codeunit item and nothing give no filter', () => {
    assert.strictEqual(exactTestName({ id: `app-${APP}` }), undefined);
    assert.strictEqual(exactTestName({ id: `codeunit-${APP}-50100` }), undefined);
    assert.strictEqual(exactTestName(undefined), undefined);
  });
});

suite('AlchemistTestController — Debug profile', () => {
  test('registers a Debug-kind run profile alongside Run', () => {
    const controller = new AlchemistTestController(() => undefined);
    const profiles = (controller as any).controller.__runProfiles as Array<{ label: string; kind: number }>;

    const debugProfile = profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug);
    assert.ok(debugProfile, 'expected a Debug profile');
    assert.strictEqual(debugProfile.label, 'Debug Tests');

    const runProfile = profiles.find(p => p.kind === vscode.TestRunProfileKind.Run);
    assert.ok(runProfile, 'the Run profile must survive');
  });

  test('debug handler starts a session carrying the selected test name', async () => {
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.resolve('/ws') }, name: 'ws', index: 0 }];
    (vscode as any).debug.startDebuggingCalls.length = 0;

    const controller = new AlchemistTestController(() => undefined);
    const profiles = (controller as any).controller.__runProfiles as Array<{ kind: number; runHandler: Function }>;
    const debugProfile = profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug)!;

    await debugProfile.runHandler({ include: [{ id: 'test-11111111-2222-3333-4444-555555555555-50100-TestCustomerInsert', label: 'TestCustomerInsert' }] }, {});

    const calls = (vscode as any).debug.startDebuggingCalls;
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].config.testFilter, 'Codeunit50100.TestCustomerInsert');
    assert.ok(String(calls[0].config.name).includes('TestCustomerInsert'));
    assert.strictEqual(calls[0].config.type, 'alchemist');

    (vscode as any).workspace.workspaceFolders = [];
  });

  test('no workspace folder: shows an error and never starts a session', async () => {
    (vscode as any).workspace.workspaceFolders = [];
    (vscode as any).debug.startDebuggingCalls.length = 0;

    const controller = new AlchemistTestController(() => undefined);
    const profiles = (controller as any).controller.__runProfiles as Array<{ kind: number; runHandler: Function }>;
    const debugProfile = profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug)!;

    await debugProfile.runHandler({ include: undefined }, {});

    assert.strictEqual((vscode as any).debug.startDebuggingCalls.length, 0, 'no session should start without a workspace folder');
  });

  test('v3 steps for real: no stepping caveat is shown', async () => {
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.resolve('/ws') }, name: 'ws', index: 0 }];
    (vscode as any).debug.startDebuggingCalls.length = 0;

    const messages: string[] = [];
    const originalShowInfo = (vscode as any).window.showInformationMessage;
    (vscode as any).window.showInformationMessage = (msg: string) => { messages.push(msg); };

    try {
      const controller = new AlchemistTestController(() => undefined);
      const profiles = (controller as any).controller.__runProfiles as Array<{ kind: number; runHandler: Function }>;
      const debugProfile = profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug)!;

      await debugProfile.runHandler({ include: undefined }, {});
      await debugProfile.runHandler({ include: undefined }, {});

      assert.strictEqual(messages.length, 0);
    } finally {
      (vscode as any).window.showInformationMessage = originalShowInfo;
      (vscode as any).workspace.workspaceFolders = [];
    }
  });

  test('selecting a test in a multi-app workspace derives sourcePaths from its app\'s dependency closure', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    const controller = new AlchemistTestController(() => undefined, model);
    await controller.refreshTestsFromModel(model);

    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.join(FIX, 'multi-app') }, name: 'ws', index: 0 }];
    (vscode as any).debug.startDebuggingCalls.length = 0;

    const mockController = (controller as any).controller;
    let testItem: any;
    mockController.items.forEach((appItem: any) => {
      appItem.children.forEach((cuItem: any) => {
        cuItem.children.forEach((ti: any) => {
          if (ti.label === 'ComputeDoubles') { testItem = ti; }
        });
      });
    });
    assert.ok(testItem, 'expected to find ComputeDoubles in the discovered tree');

    const profiles = mockController.__runProfiles as Array<{ kind: number; runHandler: Function }>;
    const debugProfile = profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug)!;
    await debugProfile.runHandler({ include: [testItem] }, {});

    const calls = (vscode as any).debug.startDebuggingCalls;
    assert.strictEqual(calls.length, 1);
    // ComputeDoubles lives in MainApp.Test, which declares a dependency on
    // MainApp — the dependency closure must carry both source paths, the
    // same multi-app derivation runTests uses (testController.ts).
    const testApp = model.getApps().find(a => a.name === 'MainApp.Test')!;
    const mainApp = model.getApps().find(a => a.name === 'MainApp')!;
    // The filter is the exact v3 name, so the same method in another codeunit does not run.
    assert.strictEqual(calls[0].config.testFilter, 'Codeunit50100.ComputeDoubles');
    assert.ok(Array.isArray(calls[0].config.sourcePaths), 'expected sourcePaths to be set');
    assert.deepStrictEqual(
      new Set(calls[0].config.sourcePaths),
      new Set([testApp.path, mainApp.path]),
    );

    (vscode as any).workspace.workspaceFolders = [];
  });

  test('nothing selected in a multi-app workspace: every app folder, and no filter', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    const controller = new AlchemistTestController(() => undefined, model);
    await controller.refreshTestsFromModel(model);
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.join(FIX, 'multi-app') }, name: 'ws', index: 0 }];
    (vscode as any).debug.startDebuggingCalls.length = 0;

    const profiles = (controller as any).controller.__runProfiles as Array<{ kind: number; runHandler: Function }>;
    await profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug)!.runHandler({ include: undefined }, {});

    const config = (vscode as any).debug.startDebuggingCalls[0].config;
    assert.deepStrictEqual(new Set(config.sourcePaths), new Set(model.getApps().map(a => a.path)));
    assert.ok(!('testFilter' in config));
    (vscode as any).workspace.workspaceFolders = [];
  });

  suite('the whole selection', () => {
    const APP = '11111111-2222-3333-4444-555555555555';
    const item = (method: string) => ({ id: `test-${APP}-50100-${method}`, label: method });
    const codeunit = { id: `codeunit-${APP}-50100`, label: 'Sales Tests', children: [item('TestA'), item('TestB'), item('TestC')] };

    /** The configurations of the sessions a Debug request starts. */
    async function debug(request: unknown, controller = new AlchemistTestController(() => undefined)): Promise<any[]> {
      (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.resolve('/ws') }, name: 'ws', index: 0 }];
      (vscode as any).debug.startDebuggingCalls.length = 0;
      const profiles = (controller as any).controller.__runProfiles as Array<{ kind: number; runHandler: Function }>;
      await profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug)!.runHandler(request, {});
      (vscode as any).workspace.workspaceFolders = [];
      return (vscode as any).debug.startDebuggingCalls.map((c: any) => c.config);
    }

    test('two selected tests: both are in the filter, and the session says how many', async () => {
      const [config] = await debug({ include: [item('TestA'), item('TestB')] });
      assert.deepStrictEqual(config.testFilter, ['Codeunit50100.TestA', 'Codeunit50100.TestB']);
      assert.strictEqual(config.name, 'ALchemist: Debug 2 tests');
    });

    test('a codeunit: its tests are the filter, not every test of the app', async () => {
      const [config] = await debug({ include: [codeunit] });
      assert.deepStrictEqual(config.testFilter, ['Codeunit50100.TestA', 'Codeunit50100.TestB', 'Codeunit50100.TestC']);
      assert.strictEqual(config.name, 'ALchemist: Debug Sales Tests');
    });

    test('an excluded test is left out', async () => {
      const [config] = await debug({ include: [codeunit], exclude: [item('TestB')] });
      assert.deepStrictEqual(config.testFilter, ['Codeunit50100.TestA', 'Codeunit50100.TestC']);
    });

    test('every selected test excluded: no session', async () => {
      assert.deepStrictEqual(await debug({ include: [item('TestA')], exclude: [codeunit] }), []);
    });

    test('a codeunit that holds every test of the session\'s apps: no filter', async () => {
      const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
      await model.scan();
      const controller = new AlchemistTestController(() => undefined, model);
      await controller.refreshTestsFromModel(model);
      const codeunits: any[] = [];
      (controller as any).controller.items.forEach((app: any) => app.children.forEach((cu: any) => codeunits.push(cu)));
      assert.strictEqual(codeunits.length, 1);
      const [config] = await debug({ include: codeunits }, controller);
      assert.ok(!('testFilter' in config));
    });

    test('nothing selected and one test excluded: every other test', async () => {
      const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
      await model.scan();
      const controller = new AlchemistTestController(() => undefined, model);
      await controller.refreshTestsFromModel(model);
      const zero = [...controller.getTestItemsById().values()].find(i => i.label === 'ComputeZero')!;
      const [config] = await debug({ include: undefined, exclude: [zero] }, controller);
      assert.strictEqual(config.testFilter, 'Codeunit50100.ComputeDoubles');
    });
  });

  test('debug session without a WorkspaceModel falls back to bundleDir alone (no empty sourcePaths)', async () => {
    (vscode as any).workspace.workspaceFolders = [{ uri: { fsPath: path.resolve('/ws') }, name: 'ws', index: 0 }];
    (vscode as any).debug.startDebuggingCalls.length = 0;

    // No model passed — legacy single-folder construction.
    const controller = new AlchemistTestController(() => undefined);
    const profiles = (controller as any).controller.__runProfiles as Array<{ kind: number; runHandler: Function }>;
    const debugProfile = profiles.find(p => p.kind === vscode.TestRunProfileKind.Debug)!;

    await debugProfile.runHandler({ include: [{ id: 'test-x', label: 'SomeTest' }] }, {});

    const calls = (vscode as any).debug.startDebuggingCalls;
    assert.strictEqual(calls.length, 1);
    assert.ok(!('sourcePaths' in calls[0].config), 'no model available — must not emit an empty/incorrect sourcePaths');
    assert.strictEqual(calls[0].config.bundleDir, path.resolve('/ws'));

    (vscode as any).workspace.workspaceFolders = [];
  });
});
