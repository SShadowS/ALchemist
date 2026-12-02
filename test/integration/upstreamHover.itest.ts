// The hover of a stepped loop against a real document: the current iteration's values for the hovered line.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DecorationManager } from '../../src/editor/decorations';
import { CoverageModel } from '../../src/execution/coverageModel';
import { IterationStore } from '../../src/iteration/iterationStore';
import { CoverageHoverProvider } from '../../src/editor/hoverProvider';
import { IterationData } from '../../src/iteration/types';

const EXTENSION_ROOT = path.resolve(__dirname, '../../../');

const SRC = [
  'codeunit 50390 LoopScratch',              // line 1
  '{',                                        // 2
  '    trigger OnRun()',                      // 3
  '    var',                                  // 4
  '        i: Integer;',                      // 5
  '        total: Integer;',                  // 6
  '    begin',                                // 7
  '        total := 0;',                      // 8
  '        for i := 1 to 3 do begin',         // 9  <- loopLine
  '            total += i;',                  // 10
  "            Message(Format(total));",      // 11
  '        end;',                             // 12 <- loopEndLine
  '    end;',                                 // 13
  '}',                                        // 14
].join('\n');

const loop = (): IterationData => ({
  loopId: '0', sourceFile: 'Loop.al', loopLine: 9, loopEndLine: 12,
  parentLoopId: null, parentIteration: null, iterationCount: 3,
  closedBy: 'exit', unsegmentable: null,
  steps: [[1, 1], [2, 3], [3, 6]].map(([i, total]) => ({
    iteration: i,
    capturedValues: [
      { variableName: 'i', value: String(i), scopeName: 'OnRun', statementId: 1 },
      { variableName: 'total', value: String(total), scopeName: 'OnRun', statementId: 2 },
    ],
    messages: [],
    linesExecuted: [9, 10, 11],
  })),
});

suite('Integration: the hover of a stepped loop', () => {
  const vscode = require('vscode');
  let dir: string;
  let doc: any;
  let dm: DecorationManager;
  let store: IterationStore;

  suiteSetup(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-hover-'));
    const file = path.join(dir, 'Loop.al');
    fs.writeFileSync(file, SRC, 'utf8');
    doc = await vscode.workspace.openTextDocument(file);
    dm = new DecorationManager(EXTENSION_ROOT);
    dm.setTestValues({
      id: 't', label: 'TestLoop', failed: false, declaration: { file, procedureLine: 2 },
      captures: [1, 2, 3].map(i => ({ scopeName: 'OnRun', sourceFile: file, variableName: 'i', value: String(i), statementId: 1 })),
      loops: [loop()], appPath: dir,
      model: CoverageModel.fromFileCoverage([{
        file: 'Loop.al',
        statements: [
          { id: 0, scope: 'OnRun', line: 8, column: 9, hits: 1 },
          { id: 1, scope: 'OnRun', line: 9, column: 9, hits: 1 },
          { id: 2, scope: 'OnRun', line: 10, column: 13, hits: 3 },
        ],
      }], dir),
    });
    dm.setFocusedTest('t');
    store = new IterationStore();
    store.load([loop()], dir);
  });
  suiteTeardown(() => {
    dm.dispose();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the host may still hold the file */ }
  });

  /** The hover text on a 1-based line. */
  function hoverText(line: number): string | undefined {
    const hover = new CoverageHoverProvider(dm, store).provideHover(doc, new vscode.Position(line - 1, 12));
    return hover && (hover.contents as any[]).map(c => (typeof c === 'string' ? c : c.value)).join('\n');
  }

  test('a stepped loop shows the value of the current iteration for the hovered line', () => {
    store.setIteration('0', 2);
    const forLine = hoverText(9)!;
    assert.ok(/Iteration 2 of 3/.test(forLine), forLine);
    assert.ok(forLine.includes('i = 2  (was 1)') && !forLine.includes('total'), forLine);
    assert.ok(hoverText(10)!.includes('total = 3  (was 1)'));
    assert.ok(!/command:/.test(forLine), 'no command links');
  });

  test('in the All view the loop line shows the series of the focused test and no links', () => {
    store.showAll('0');
    const text = hoverText(9)!;
    assert.ok(text.includes('TestLoop') && text.includes('i = 3'), text);
    assert.ok(!/command:|Iteration/.test(text), text);
  });
});
