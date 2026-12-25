// The focused test's values and hit counts, painted through the real VS Code API:
// real decoration types, real documents, real path resolution on the host platform.
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { DecorationManager } from '../../src/editor/decorations';
import { CoverageModel } from '../../src/execution/coverageModel';
import { CapturedValue } from '../../src/runner/outputParser';
import { FileCoverage } from '../../src/execution/protocolV2Types';

const FIX = path.resolve(__dirname, '../../../test/fixtures');
const APP_ROOT = path.join(FIX, 'multi-app', 'MainApp.Test');
const AL_FILE = path.join(APP_ROOT, 'src', 'SomeTest.Codeunit.al');
const FOO_FILE = path.join(FIX, 'src', 'Foo.al');
const EXTENSION_ROOT = path.resolve(__dirname, '../../../');

type Call = { type: any; ranges: any[] };

/** Opens `file`, hands the manager one focused test with these captures, and paints. */
async function paintFocusedTest(file: string, appPath: string, coverage: FileCoverage[], captures: Array<Omit<CapturedValue, 'sourceFile'>>) {
  const vscode = require('vscode');
  const doc = await vscode.workspace.openTextDocument(file);
  const calls: Call[] = [];
  const editor = wrapEditor(await vscode.window.showTextDocument(doc), calls);
  const dm = new DecorationManager(EXTENSION_ROOT);
  dm.setTestValues({
    id: 't', label: 'T', failed: false,
    declaration: { file, procedureLine: 0 },
    captures: captures.map(c => ({ ...c, sourceFile: file })),
    loops: [], appPath,
    model: CoverageModel.fromFileCoverage(coverage, appPath),
  });
  dm.setFocusedTest('t');
  dm.paint(editor);
  const last = (type: unknown) => calls.filter(c => c.type === type).pop()?.ranges ?? [];
  return {
    dm,
    captures: last((dm as any).capturedValueDecorationType),
    hitCounts: last((dm as any).hitCountDecorationType),
  };
}

const sut = { scopeName: 'ComputeDoubles_Scope_1', variableName: 'Sut', value: 'codeunit', statementId: 0 };
const sutStatement = [{ id: 0, scope: 'ComputeDoubles_Scope_1', line: 14, column: 1, hits: 1 }];
const statementFixture = (): FileCoverage[] =>
  JSON.parse(fs.readFileSync(path.join(FIX, 'v2-summary-statements.json'), 'utf8')).coverage;

suite('Integration: the focused test painted through real VS Code APIs', () => {
  test('a capture lands on the line of its statement, coverage path relative to the app', async () => {
    const { dm, captures } = await paintFocusedTest(AL_FILE, APP_ROOT,
      [{ file: 'src/SomeTest.Codeunit.al', statements: sutStatement }], [sut]);
    assert.strictEqual(captures.length, 1);
    assert.strictEqual(captures[0].range.start.line, 13, 'line 14 is 0-based 13');
    dm.dispose();
  });

  test('the runner writes absolute paths with forward slashes: the capture still lands', async () => {
    const { dm, captures } = await paintFocusedTest(AL_FILE, APP_ROOT,
      [{ file: AL_FILE.replace(/\\/g, '/'), statements: sutStatement }], [sut]);
    assert.strictEqual(captures.length, 1);
    dm.dispose();
  });

  test('captures land on their exact lines and the count on the repeated line', async () => {
    const { dm, captures, hitCounts } = await paintFocusedTest(FOO_FILE, FIX, statementFixture(),
      [{ scopeName: 'DoWork', variableName: 'total', value: '55', statementId: 2 }]);
    // Statement 2 is on line 13; ordering by covered line would have put it on line 12.
    assert.strictEqual(captures.length, 1);
    assert.strictEqual(captures[0].range.start.line, 12);
    // Statements 0 and 1 share line 12, each hit 10 times.
    assert.strictEqual(hitCounts.length, 1);
    assert.strictEqual(hitCounts[0].range.start.line, 11);
    assert.strictEqual(hitCounts[0].renderOptions.after.contentText.trim(), 'ran 10× in all tests');
    dm.dispose();
  });

  test('a value and a hit count on the same line: the value type is created first, so its text renders first', async () => {
    // The rendered order of two "after" texts cannot be read back; the order the two types were created in can.
    const vscode = require('vscode');
    const sinon = require('sinon');
    const createSpy = sinon.spy(vscode.window, 'createTextEditorDecorationType');
    try {
      const { dm, captures, hitCounts } = await paintFocusedTest(FOO_FILE, FIX, statementFixture(),
        [{ scopeName: 'DoWork', variableName: 'first', value: '5', statementId: 0 }]);
      const created: unknown[] = createSpy.returnValues;
      const captureIdx = created.indexOf((dm as any).capturedValueDecorationType);
      const hitCountIdx = created.indexOf((dm as any).hitCountDecorationType);
      assert.ok(captureIdx >= 0 && captureIdx < hitCountIdx, `capture type ${captureIdx}, hit count type ${hitCountIdx}`);
      assert.strictEqual(captures.length, 1);
      assert.strictEqual(captures[0].range.start.line, 11);
      assert.strictEqual(hitCounts.length, 1);
      assert.strictEqual(hitCounts[0].range.start.line, 11);
      dm.dispose();
    } finally {
      createSpy.restore();
    }
  });

  test('coverage with no statement table paints no value and does not throw', async () => {
    const { dm, captures, hitCounts } = await paintFocusedTest(FOO_FILE, FIX,
      [{ file: 'src/Foo.al', lines: [{ line: 1, hits: 1 }], totalStatements: 1, hitStatements: 1 }],
      [{ scopeName: 'DoWork', variableName: 'x', value: '1', statementId: 0 }]);
    assert.strictEqual(captures.length, 0);
    assert.strictEqual(hitCounts.length, 0);
    dm.dispose();
  });
});

/** Holds the real document; `setDecorations` is recorded, as the real editor's slot cannot be replaced. */
function wrapEditor(real: any, calls: Call[]): any {
  return {
    document: real.document,
    selection: real.selection,
    visibleRanges: real.visibleRanges,
    options: real.options,
    setDecorations: (type: any, ranges: any[]) => {
      calls.push({ type, ranges });
    },
  };
}
