import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { AlchemistTestController, buildTestTree, groupTestItemsByApp, testItemId } from '../../src/testing/testController';
import { WorkspaceModel } from '../../src/workspace/workspaceModel';

const FIX = path.resolve(__dirname, '../../../test/fixtures');

suite('TestController — buildTestTree (pure)', () => {
  test('multi-app fixture produces App→Codeunit→Procedure tree', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'multi-app')]);
    await model.scan();
    const tree = buildTestTree(model);

    assert.strictEqual(tree.length, 2);
    const mainAppNode = tree.find(n => n.app.name === 'MainApp');
    const testAppNode = tree.find(n => n.app.name === 'MainApp.Test');
    assert.ok(mainAppNode);
    assert.ok(testAppNode);

    assert.strictEqual(mainAppNode.codeunits.length, 0, 'MainApp has no tests');
    assert.strictEqual(testAppNode.codeunits.length, 1, 'MainApp.Test has one test codeunit');

    const codeunit = testAppNode.codeunits[0];
    assert.strictEqual(codeunit.codeunitName, 'SomeTestCodeunit');
    assert.deepStrictEqual(
      codeunit.tests.map(t => t.name).sort(),
      ['ComputeDoubles', 'ComputeZero'],
    );
  });

  test('single-app fixture produces one app node', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'single-app')]);
    await model.scan();
    const tree = buildTestTree(model);
    assert.strictEqual(tree.length, 1);
    assert.strictEqual(tree[0].codeunits.length, 1);
  });

  test('no-app fixture produces empty tree', async () => {
    const model = new WorkspaceModel([path.join(FIX, 'no-app')]);
    await model.scan();
    const tree = buildTestTree(model);
    assert.deepStrictEqual(tree, []);
  });
});

suite('TestController — multi-app id uniqueness', () => {
  test('compound ids differ for same-named procs across two apps', async () => {
    const os = require('os');
    const fsp = require('fs');
    const tmp = fsp.mkdtempSync(path.join(os.tmpdir(), 'alchemist-collision-test-'));
    try {
      // App A with codeunit containing test "Setup"
      fsp.mkdirSync(path.join(tmp, 'AppA/src'), { recursive: true });
      fsp.writeFileSync(path.join(tmp, 'AppA/app.json'),
        JSON.stringify({ id: 'aaa', name: 'AppA', publisher: 'p', version: '1.0.0.0' }));
      fsp.writeFileSync(path.join(tmp, 'AppA/src/T.al'),
        'codeunit 50000 ATest\n{\n  Subtype = Test;\n  [Test]\n  procedure Setup()\n  begin\n  end;\n}');

      // App B with codeunit containing test "Setup" too
      fsp.mkdirSync(path.join(tmp, 'AppB/src'), { recursive: true });
      fsp.writeFileSync(path.join(tmp, 'AppB/app.json'),
        JSON.stringify({ id: 'bbb', name: 'AppB', publisher: 'p', version: '1.0.0.0' }));
      fsp.writeFileSync(path.join(tmp, 'AppB/src/T.al'),
        'codeunit 50100 BTest\n{\n  Subtype = Test;\n  [Test]\n  procedure Setup()\n  begin\n  end;\n}');

      const model = new WorkspaceModel([tmp]);
      await model.scan();

      const tree = buildTestTree(model);
      assert.strictEqual(tree.length, 2);

      // For each app's tree, build the compound id the same way refreshTestsFromModel does.
      const ids: string[] = [];
      for (const node of tree) {
        for (const cu of node.codeunits) {
          for (const t of cu.tests) {
            ids.push(testItemId(node.app.id, cu.codeunitId, t.name));
          }
        }
      }
      assert.strictEqual(ids.length, 2, 'two test items expected');
      assert.notStrictEqual(ids[0], ids[1], 'compound ids must differ even when bare names collide');
    } finally {
      fsp.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

suite('TestController — a tree behind the files', () => {
  const os = require('os');
  const fsp = require('fs');
  const T = 'codeunit 50000 ATest\n{\n  Subtype = Test;\n  [Test]\n  procedure A()\n  begin\n  end;\n}';
  let tmp: string;
  let model: WorkspaceModel;

  setup(async () => {
    tmp = fsp.mkdtempSync(path.join(os.tmpdir(), 'alchemist-stale-tree-'));
    fsp.mkdirSync(path.join(tmp, 'src'));
    fsp.writeFileSync(path.join(tmp, 'app.json'), JSON.stringify({ id: 'aaa', name: 'AppA', publisher: 'p', version: '1.0.0.0' }));
    fsp.writeFileSync(path.join(tmp, 'src/T.al'), T);
    model = new WorkspaceModel([tmp]);
    await model.scan();
  });
  teardown(() => fsp.rmSync(tmp, { recursive: true, force: true }));

  test('rescanTests shows the test lines of the files as they are now, before it returns', async () => {
    const controller = new AlchemistTestController(() => undefined, model);
    await controller.refreshTestsFromModel(model);
    const id = testItemId('aaa', 50000, 'A');
    assert.strictEqual(controller.getTestItemsById().get(id)!.range!.start.line, 3);

    fsp.writeFileSync(path.join(tmp, 'src/T.al'), `// one\n// two\n${T}`);
    controller.rescanTests(model);

    assert.strictEqual(controller.getTestItemsById().get(id)!.range!.start.line, 5);
    controller.dispose();
  });

  test('a result line of a test the tree does not have refreshes the tree when the run ends', async () => {
    const added = { type: 'test', codeunit: 50001, method: 'B', name: 'Codeunit50001.B', status: 'fail', message: 'boom' };
    const engine = {
      runTests: async (_req: unknown, onTest: (e: unknown) => void) => {
        onTest(added);
        return { mode: 'test', tests: [], messages: [], stderrOutput: [], coverage: [], exitCode: 1, durationMs: 1, capturedValues: [], cached: false, iterations: [], testEvents: [added] };
      },
      cancel: async () => {},
    };
    const controller = new AlchemistTestController(() => engine as any, model);
    await controller.refreshTestsFromModel(model);
    // A git pull: the file is new on disk and no editor saved it.
    fsp.writeFileSync(path.join(tmp, 'src/New.al'), T.replace('50000 ATest', '50001 BTest').replace('procedure A', 'procedure B'));

    await (controller as any).controller.__runProfiles[0].runHandler(new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);

    assert.ok(controller.getTestItemsById().has(testItemId('aaa', 50001, 'B')));
    controller.dispose();
  });

  test('an order hint of the summary goes to the output of its test; one for a test with no item goes nowhere', async () => {
    const line = { type: 'test', codeunit: 50000, method: 'A', name: 'Codeunit50000.A', status: 'fail', message: 'boom' };
    const engine = {
      runTests: async () => ({
        mode: 'test', tests: [], messages: [], stderrOutput: [], coverage: [], exitCode: 1, durationMs: 1, capturedValues: [], cached: false, iterations: [],
        testEvents: [line],
        orderHints: [
          { name: 'Codeunit50000.A', orderHint: 'passes alone, fails after Codeunit50000.B' },
          { name: 'Codeunit50009.Gone', orderHint: 'no item' },
        ],
      }),
      cancel: async () => {},
    };
    const controller = new AlchemistTestController(() => engine as any, model);
    await controller.refreshTestsFromModel(model);

    await (controller as any).controller.__runProfiles[0].runHandler(new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);

    const run = (controller as any).controller.__lastTestRun;
    assert.deepStrictEqual(run.outputCalls.map((c: any) => [c.output, c.item.id]), [
      ['Order hint: passes alone, fails after Codeunit50000.B\r\n', testItemId('aaa', 50000, 'A')],
    ]);
    controller.dispose();
  });

  test('a profile run shows no order hint', async () => {
    const line = { type: 'test', codeunit: 50000, method: 'A', name: 'Codeunit50000.A', status: 'pass' };
    const engine = {
      runTests: async () => ({
        mode: 'test', tests: [], messages: [], stderrOutput: [], coverage: [], exitCode: 0, durationMs: 1, capturedValues: [], cached: false, iterations: [],
        testEvents: [line], orderHints: [{ name: 'Codeunit50000.A', orderHint: 'x' }],
      }),
      cancel: async () => {},
    };
    const controller = new AlchemistTestController(() => engine as any, model, {}, { profileDir: () => tmp });
    await controller.refreshTestsFromModel(model);

    await controller.profileTests([]);

    assert.deepStrictEqual((controller as any).controller.__lastTestRun.outputCalls, []);
    controller.dispose();
  });

  test('a run whose every line has an item scans nothing again', async () => {
    const engine = {
      runTests: async () => ({ mode: 'test', tests: [], messages: [], stderrOutput: [], coverage: [], exitCode: 0, durationMs: 1, capturedValues: [], cached: false, iterations: [] }),
      cancel: async () => {},
    };
    const controller = new AlchemistTestController(() => engine as any, model);
    await controller.refreshTestsFromModel(model);
    fsp.writeFileSync(path.join(tmp, 'src/New.al'), T.replace('50000 ATest', '50001 BTest'));

    await (controller as any).controller.__runProfiles[0].runHandler(new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token);

    assert.strictEqual(controller.getTestItemsById().size, 1);
    controller.dispose();
  });
});

suite('TestController — testItemId', () => {
  test('is test-<app guid>-<codeunit id>-<method>', () => {
    assert.strictEqual(
      testItemId('11111111-1111-1111-1111-111111111111', 50100, 'Setup'),
      'test-11111111-1111-1111-1111-111111111111-50100-Setup',
    );
  });
});

suite('TestController — groupTestItemsByApp', () => {
  test('groups items by owning app using their id prefix', () => {
    const aaa = '11111111-1111-1111-1111-111111111111';
    const bbb = '22222222-2222-2222-2222-222222222222';
    const items = [
      { id: `app-${aaa}` },
      { id: `codeunit-${aaa}-50100` },
      { id: `test-${aaa}-50100-Foo` },
      { id: `test-${bbb}-50200-Bar` },
    ];
    const groups = groupTestItemsByApp(items);
    assert.strictEqual(groups.size, 2);
    assert.strictEqual(groups.get(aaa)!.length, 3);
    assert.strictEqual(groups.get(bbb)!.length, 1);
  });

  test('items with unparseable ids land in an empty-id bucket', () => {
    const items = [{ id: 'something-weird' }];
    const groups = groupTestItemsByApp(items);
    assert.ok(groups.has(''));
  });

  test('non-GUID app id lands in the empty bucket (defensive)', () => {
    // Apps with non-standard ids should not crash the grouper.
    const items = [{ id: 'app-not-a-guid' }];
    const groups = groupTestItemsByApp(items);
    assert.ok(groups.has(''));
    assert.strictEqual(groups.get('')!.length, 1);
  });
});
