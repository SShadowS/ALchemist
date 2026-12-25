import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { findLoopAtCursor, registerIterationCommands, targetLoopId } from '../../src/iteration/iterationCommands';
import { IterationStore } from '../../src/iteration/iterationStore';
import { IterationData, LoopInfo } from '../../src/iteration/types';

const loops: LoopInfo[] = [
  { loopId: 'L0', sourceFile: 'src/Test.al', loopLine: 3, loopEndLine: 20, parentLoopId: null, parentIteration: null, iterationCount: 5, currentIteration: 1 },
  { loopId: 'L1', sourceFile: 'src/Test.al', loopLine: 8, loopEndLine: 15, parentLoopId: 'L0', parentIteration: null, iterationCount: 3, currentIteration: 1 },
];

suite('iterationCommands', () => {
  test('findLoopAtCursor returns innermost loop when cursor is inside nested loop', () => {
    // Cursor at line 10 (1-based) → inside L1 (8-15) which is inside L0 (3-20)
    const result = findLoopAtCursor(loops, 10);
    assert.strictEqual(result, 'L1');
  });

  test('findLoopAtCursor returns outer loop when cursor is between inner and outer', () => {
    // Cursor at line 5 (1-based) → inside L0 (3-20) but not inside L1 (8-15)
    const result = findLoopAtCursor(loops, 5);
    assert.strictEqual(result, 'L0');
  });

  test('findLoopAtCursor returns nearest loop above cursor when outside all loops', () => {
    // Cursor at line 22 (1-based) → outside both loops, nearest above is L0
    const result = findLoopAtCursor(loops, 22);
    assert.strictEqual(result, 'L0');
  });

  test('findLoopAtCursor returns null when no loops exist', () => {
    const result = findLoopAtCursor([], 5);
    assert.strictEqual(result, null);
  });

  test('findLoopAtCursor returns loop when cursor is on loop start line', () => {
    const result = findLoopAtCursor(loops, 3);
    assert.strictEqual(result, 'L0');
  });

  test('findLoopAtCursor returns loop when cursor is on loop end line', () => {
    const result = findLoopAtCursor(loops, 15);
    assert.strictEqual(result, 'L1');
  });
});

suite('iteration commands: the loop of the active document', () => {
  const WS = path.resolve('/ws');
  const A = path.join(WS, 'src', 'A.al');
  const B = path.join(WS, 'src', 'B.al');
  const loopOf = (loopId: string, sourceFile: string, over: Partial<IterationData> = {}): IterationData => ({
    loopId, sourceFile, loopLine: 10, loopEndLine: 12, parentLoopId: null, parentIteration: null, iterationCount: 3,
    steps: [1, 2, 3].map(iteration => ({ iteration, capturedValues: [], messages: [], linesExecuted: [] })),
    ...over,
  });
  /** An editor on `file` with the cursor on a 1-based line. */
  const editorAt = (file: string, line: number): any => ({ document: { uri: { fsPath: file } }, selection: { active: { line: line - 1 } } });

  let store: IterationStore;
  let run: (command: string, loopId?: string) => void;
  const original = { registerCommand: (vscode.commands as any).registerCommand, active: vscode.window.activeTextEditor };

  setup(() => {
    store = new IterationStore();
    store.load([loopOf('a', 'src/A.al'), loopOf('b', 'src/B.al')], WS);
    const handlers = new Map<string, (loopId?: string) => void>();
    (vscode.commands as any).registerCommand = (id: string, handler: (loopId?: string) => void) => {
      handlers.set(id, handler);
      return { dispose() {} };
    };
    registerIterationCommands({ subscriptions: [] } as any, store);
    run = (command, loopId) => handlers.get(`alchemist.${command}`)!(loopId);
  });
  teardown(() => {
    (vscode.commands as any).registerCommand = original.registerCommand;
    (vscode.window as any).activeTextEditor = original.active;
  });

  const iterations = () => [store.getCurrentIteration('a'), store.getCurrentIteration('b')];

  test('next and previous step only the loop of the active document, though both loops are on line 10', () => {
    (vscode.window as any).activeTextEditor = editorAt(B, 11);
    run('iterationNext');
    run('iterationNext');
    assert.deepStrictEqual(iterations(), [0, 2]);
    run('iterationPrev');
    assert.deepStrictEqual(iterations(), [0, 1]);

    (vscode.window as any).activeTextEditor = editorAt(A, 11);
    run('iterationPrev');
    assert.deepStrictEqual(iterations(), [3, 1], 'from All, previous goes to the last iteration');
  });

  test('Show All goes back to All for the loop of the active document only', () => {
    store.setIteration('a', 2);
    store.setIteration('b', 2);
    (vscode.window as any).activeTextEditor = editorAt(A, 10);
    run('iterationShowAll');
    assert.deepStrictEqual(iterations(), [0, 2]);
  });

  test('a file with no loop steps nothing', () => {
    (vscode.window as any).activeTextEditor = editorAt(path.join(WS, 'src', 'C.al'), 11);
    run('iterationNext');
    assert.deepStrictEqual(iterations(), [0, 0]);
  });

  test('no active editor is a no-op', () => {
    (vscode.window as any).activeTextEditor = undefined;
    for (const command of ['iterationNext', 'iterationPrev', 'iterationShowAll']) { run(command); }
    assert.deepStrictEqual(iterations(), [0, 0]);
  });

  test('in an inner loop the cursor steps the run of the outer loop\'s current iteration', () => {
    const inner = (n: number) => loopOf(`in${n}`, 'src/A.al', { loopLine: 11, loopEndLine: 11, parentLoopId: 'a', parentIteration: n });
    store.load([loopOf('a', 'src/A.al'), inner(1), inner(2), inner(3)], WS);
    store.setIteration('a', 3);
    (vscode.window as any).activeTextEditor = editorAt(A, 11);
    run('iterationNext');
    assert.deepStrictEqual(['in1', 'in2', 'in3'].map(id => store.getCurrentIteration(id)), [0, 0, 1]);
  });

  test('a loop id from a lens wins over the cursor', () => {
    (vscode.window as any).activeTextEditor = editorAt(A, 11);
    run('iterationNext', 'b');
    assert.deepStrictEqual(iterations(), [0, 1]);
  });

  test('an unsegmentable loop at the cursor is skipped, also when a lens names it', () => {
    store.load([loopOf('a', 'src/A.al', { loopLine: 2, loopEndLine: 4 }), loopOf('u', 'src/A.al', { steps: [], iterationCount: 0, unsegmentable: 'emptyBody' })], WS);
    (vscode.window as any).activeTextEditor = editorAt(A, 11);
    run('iterationNext');
    assert.strictEqual(store.getCurrentIteration('a'), 1, 'the nearest loop above that can be stepped');
    assert.doesNotThrow(() => run('iterationNext', 'u'));
    assert.strictEqual(store.getCurrentIteration('u'), 0);
  });

  test('there is no first or last command', () => {
    assert.throws(() => run('iterationFirst'));
    assert.throws(() => run('iterationLast'));
  });

  test('targetLoopId: the loop of the editor at its cursor, else null', () => {
    assert.strictEqual(targetLoopId(store, editorAt(B, 11)), 'b');
    assert.strictEqual(targetLoopId(store, editorAt(B, 5)), null, 'above the loop: nothing at or above the cursor');
    assert.strictEqual(targetLoopId(store, undefined), null);
  });
});
