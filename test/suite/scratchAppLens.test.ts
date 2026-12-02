import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ScratchManager } from '../../src/scratch/scratchManager';
import { ScratchAppLens } from '../../src/scratch/scratchAppLens';
import { AlApp } from '../../src/workspace/types';

const makeApp = (id: string, name: string): AlApp => ({
  path: `/ws/${name}`, id, name, publisher: 'p', version: '1.0.0.0', dependencies: [],
});

function fakeMemento() {
  const map = new Map<string, unknown>();
  return {
    keys: () => [...map.keys()],
    get: <T>(key: string, fallback?: T): T => (map.has(key) ? map.get(key) : fallback) as T,
    update: async (key: string, value: unknown) => { if (value === undefined) { map.delete(key); } else { map.set(key, value); } },
  };
}

suite('ScratchAppLens: the app a scratch file runs against', () => {
  const sales = makeApp('sales', 'Sales App');
  const stock = makeApp('stock', 'Stock App');
  let tmpRoot: string;
  let state: ReturnType<typeof fakeMemento>;
  let manager: ScratchManager;
  let apps: AlApp[];
  let lens: ScratchAppLens;
  let scratch: string;
  let ran: string[];
  let fired: number;
  let offered: any[];
  let warnings: string[];
  const original = {
    showQuickPick: vscode.window.showQuickPick,
    showWarningMessage: vscode.window.showWarningMessage,
    activeTextEditor: vscode.window.activeTextEditor,
  };

  const doc = (filePath: string) => ({ uri: { fsPath: filePath } }) as unknown as vscode.TextDocument;
  /** Answers the quick pick with the item that has `label`, or cancels. */
  const pick = (label: string | undefined) => {
    (vscode.window as any).showQuickPick = async (items: any[]) => {
      offered = items;
      return items.find(i => i.label === label);
    };
  };

  setup(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-scratchlens-'));
    state = fakeMemento();
    manager = new ScratchManager(tmpRoot, state);
    scratch = path.join(manager.getScratchDir(), 'scratch1', 'scratch1.al');
    apps = [sales, stock];
    ran = [];
    fired = 0;
    offered = [];
    warnings = [];
    lens = new ScratchAppLens(manager, () => apps, (filePath) => { ran.push(filePath); });
    lens.onDidChangeCodeLenses(() => { fired++; });
    (vscode.window as any).showWarningMessage = (message: string) => { warnings.push(message); };
  });
  teardown(() => {
    Object.assign(vscode.window, original);
    lens.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test('a scratch file with no stored app: one lens on line 0, Runs standalone', () => {
    const lenses = lens.provideCodeLenses(doc(scratch));
    assert.strictEqual(lenses.length, 1);
    assert.deepStrictEqual(lenses[0].range, new vscode.Range(0, 0, 0, 0));
    assert.deepStrictEqual(lenses[0].command, {
      title: 'Runs standalone', command: 'alchemist.selectScratchApp', arguments: [scratch],
    });
  });

  test('a scratch file with a stored app names it', async () => {
    await manager.setAppId(scratch, 'sales');
    const lenses = lens.provideCodeLenses(doc(scratch));
    assert.strictEqual(lenses.length, 1);
    assert.strictEqual(lenses[0].command?.title, 'Runs against: Sales App');
    assert.deepStrictEqual(lenses[0].command?.arguments, [scratch]);
  });

  test('a project file gets no lens', () => {
    assert.deepStrictEqual(lens.provideCodeLenses(doc(path.join(tmpRoot, 'src', 'Codeunit.al'))), []);
  });

  test('the title falls back to standalone when the stored app left the workspace', async () => {
    await manager.setAppId(scratch, 'sales');
    apps = [stock];
    assert.strictEqual(lens.provideCodeLenses(doc(scratch))[0].command?.title, 'Runs standalone');
  });

  test('refresh fires the change event', () => {
    lens.refresh();
    assert.strictEqual(fired, 1);
  });

  test('the pick offers Standalone and then the workspace apps', async () => {
    pick(undefined);
    await lens.select(scratch);
    assert.deepStrictEqual(offered.map(i => i.label), ['Standalone', 'Sales App', 'Stock App']);
    assert.deepStrictEqual(offered.map(i => i.description), [undefined, '/ws/Sales App', '/ws/Stock App']);
  });

  test('selecting an app stores the id, fires the change event and runs once', async () => {
    pick('Stock App');
    await lens.select(scratch);
    assert.strictEqual(manager.getAppId(scratch), 'stock');
    assert.strictEqual(fired, 1);
    assert.deepStrictEqual(ran, [scratch]);
    assert.strictEqual(lens.provideCodeLenses(doc(scratch))[0].command?.title, 'Runs against: Stock App');
  });

  test('picking Standalone removes the key and reruns', async () => {
    await manager.setAppId(scratch, 'sales');
    pick('Standalone');
    await lens.select(scratch);
    assert.deepStrictEqual(state.keys(), []);
    assert.strictEqual(fired, 1);
    assert.deepStrictEqual(ran, [scratch]);
  });

  test('cancelling the pick changes nothing and runs nothing', async () => {
    await manager.setAppId(scratch, 'sales');
    pick(undefined);
    await lens.select(scratch);
    assert.strictEqual(manager.getAppId(scratch), 'sales');
    assert.strictEqual(fired, 0);
    assert.deepStrictEqual(ran, []);
  });

  test('with no apps the pick offers only Standalone', async () => {
    apps = [];
    pick('Standalone');
    await lens.select(scratch);
    assert.deepStrictEqual(offered.map(i => i.label), ['Standalone']);
    assert.deepStrictEqual(ran, [scratch]);
  });

  test('from the palette the active scratch file is the one', async () => {
    (vscode.window as any).activeTextEditor = { document: doc(scratch) };
    pick('Sales App');
    await lens.select();
    assert.strictEqual(manager.getAppId(scratch), 'sales');
    assert.deepStrictEqual(ran, [scratch]);
  });

  test('a file that is not a scratch file warns and asks nothing', async () => {
    pick('Sales App');
    await lens.select(path.join(tmpRoot, 'src', 'Codeunit.al'));
    assert.deepStrictEqual(warnings, ['No active scratch file.']);
    assert.deepStrictEqual(offered, []);
    assert.deepStrictEqual(ran, []);
    assert.deepStrictEqual(state.keys(), []);
  });

  test('with no file and no active editor it warns', async () => {
    (vscode.window as any).activeTextEditor = undefined;
    await lens.select();
    assert.deepStrictEqual(warnings, ['No active scratch file.']);
  });
});
