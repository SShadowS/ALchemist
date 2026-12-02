// Stepping a loop through the real VS Code API: the inline values of one iteration, and the loop lenses.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DecorationManager } from '../../src/editor/decorations';
import { CoverageModel } from '../../src/execution/coverageModel';
import { IterationCodeLensProvider } from '../../src/iteration/iterationCodeLensProvider';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData } from '../../src/iteration/types';

const FIX = path.resolve(__dirname, '../../../test/fixtures');
const APP_ROOT = path.join(FIX, 'parity-loop-fixture');
// Line 8: `for i := 1 to 5 do`. Line 9: `sum += i;`, which has no `:=`.
const AL_FILE = path.join(APP_ROOT, 'CU1.al');
const EXTENSION_ROOT = path.resolve(__dirname, '../../../');

const loopOf = (sourceFile: string): IterationData => ({
  loopId: '0', sourceFile, loopLine: 8, loopEndLine: 9,
  parentLoopId: null, parentIteration: null, iterationCount: 3,
  steps: [1, 3, 6].map((sum, n) => ({
    iteration: n + 1,
    capturedValues: [
      { variableName: 'I', value: String(n + 1), scopeName: 'DoLoop', statementId: 0 },
      { variableName: 'sum', value: String(sum), scopeName: 'DoLoop', statementId: 1 },
    ],
    messages: [],
    linesExecuted: [8, 9],
  })),
});

suite('Integration: stepping a loop through real VS Code APIs', () => {
  const vscode = require('vscode');

  test('an iteration is painted by statement: a `sum += i` line gets its value', async () => {
    const doc = await vscode.workspace.openTextDocument(AL_FILE);
    const calls: { type: any; ranges: any[] }[] = [];
    const editor = wrapEditor(await vscode.window.showTextDocument(doc), calls);
    const dm = new DecorationManager(EXTENSION_ROOT);
    try {
      dm.setTestValues({
        id: 't', label: 'T', failed: false, declaration: { file: AL_FILE, procedureLine: 0 },
        captures: [{ scopeName: 'DoLoop', sourceFile: AL_FILE, variableName: 'sum', value: '15', statementId: 2 }],
        loops: [loopOf('CU1.al')], appPath: APP_ROOT,
        model: CoverageModel.fromFileCoverage([{
          file: 'CU1.al',
          statements: [
            { id: 0, scope: 'DoLoop', line: 8, column: 9, hits: 1 },
            { id: 1, scope: 'DoLoop', line: 9, column: 13, hits: 3 },
            { id: 2, scope: 'DoLoop', line: 10, column: 9, hits: 1 },
          ],
        }], APP_ROOT),
      });
      dm.setFocusedTest('t');
      const store = new IterationStore();
      store.load([loopOf('CU1.al')], APP_ROOT);
      const step = store.setIteration('0', 2)!;

      dm.applyIterationView(editor, step, [], { start: 8, end: 9 });

      const texts = (calls.filter(c => c.type === (dm as any).capturedValueDecorationType).pop()?.ranges ?? [])
        .map((r: any) => `${r.range.start.line + 1}:${r.renderOptions.after.contentText.trim()}`);
      // The runner's `I` on the `for i` line, the iteration's sum on line 9, the run's value after the loop.
      assert.deepStrictEqual(texts.sort(), ['10:sum = 15', '8:I = 2', '9:sum = 3']);
    } finally {
      dm.dispose();
    }
  });

  test('the loop lenses are provided for a scratch file outside every workspace folder', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-lens-'));
    const file = path.join(dir, 'scratch1.al');
    fs.writeFileSync(file, fs.readFileSync(AL_FILE, 'utf8'), 'utf8');
    const doc = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(doc);
    assert.strictEqual(vscode.workspace.getWorkspaceFolder(doc.uri), undefined, 'the file is in no workspace folder');

    const store = new IterationStore();
    const provider = new IterationCodeLensProvider(store);
    // The extension registers it for `al`. This host may have no AL language, so the language of the document is used.
    const registration = vscode.languages.registerCodeLensProvider({ language: doc.languageId }, provider);
    try {
      store.load([loopOf(file)], dir);
      const titles = async () => ((await vscode.commands.executeCommand('vscode.executeCodeLensProvider', doc.uri, 10)) as any[])
        .filter(l => String(l.command?.command).startsWith('alchemist.iteration'))
        .map(l => `${l.range.start.line + 1}:${l.command.title}`);

      assert.deepStrictEqual(await titles(), ['8:◀', '8:All (3)', '8:▶', '8:Table']);
      store.nextIteration('0');
      assert.deepStrictEqual(await titles(), ['8:◀', '8:1 of 3', '8:▶', '8:Table']);
    } finally {
      registration.dispose();
      provider.dispose();
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the host may still hold the file */ }
    }
  });
});

/** The real document with a recorded setDecorations: the real slot is not writable. */
function wrapEditor(real: any, calls: { type: any; ranges: any[] }[]): any {
  return {
    document: real.document,
    selection: real.selection,
    setDecorations: (type: any, ranges: any[]) => { calls.push({ type, ranges }); },
  };
}
